import { geoToWorld, isPlanarWorldGeoJson } from "./geo.js";
import {
  distance3D,
  projectPointToSegment2D,
  ROUTING_EPSILON,
} from "./roadGraph.js";
const TRANSIT_STOP_ATTACH_MAX_M = 25;
export function extractTransitStops(layers, transform) {
  const stops = [];
  let idx = 0;
  for (const layer of layers) {
    const activeTransform =
      transform && !isPlanarWorldGeoJson(layer.collection)
        ? transform
        : undefined;
    for (const feature of layer.collection.features) {
      const cat =
        typeof feature.properties.category === "string"
          ? feature.properties.category
          : layer.entry.category;
      if (cat !== "bus-stop" || feature.geometry.type !== "Point") continue;
      const props = feature.properties;
      const name =
        pickString(props.BusStopName) ??
        pickString(props.busStopName) ??
        pickString(props.name) ??
        `停留所 ${idx + 1}`;
      const routeId = pickString(props.routeId) ?? pickString(props.RouteId);
      const routeName =
        pickString(props.routeName) ?? pickString(props.RouteName);
      stops.push({
        id: String(feature.id ?? props.id ?? `stop-${idx}`),
        name,
        point: toWorldPoint(feature.geometry.coordinates, activeTransform),
        ...(routeId ? { routeId } : {}),
        ...(routeName ? { routeName } : {}),
      });
      idx += 1;
    }
  }
  return stops;
}
export function extractTransitLines(layers, transform) {
  const lines = [];
  let idx = 0;
  for (const layer of layers) {
    const activeTransform =
      transform && !isPlanarWorldGeoJson(layer.collection)
        ? transform
        : undefined;
    for (const feature of layer.collection.features) {
      const cat =
        typeof feature.properties.category === "string"
          ? feature.properties.category
          : layer.entry.category;
      if (cat !== "bus-route") continue;
      const props = feature.properties;
      const routeId =
        pickString(props.routeId) ??
        pickString(props.RouteId) ??
        String(feature.id ?? props.id ?? `route-${idx}`);
      const name =
        pickString(props.RouteName) ??
        pickString(props.routeName) ??
        pickString(props.name) ??
        layer.entry.name;
      const color =
        pickString(props.routeColor) ??
        pickString(props.color) ??
        layer.entry.color ??
        "#1565c0";
      const oneWay = props.oneWay === true;
      const rawLines = extractTransitGeometryLines(feature.geometry);
      rawLines.forEach((coords, partIdx) => {
        if (coords.length < 2) return;
        lines.push({
          key: `${routeId}#${idx}_${partIdx}`,
          routeId,
          name,
          color,
          oneWay,
          points: coords.map((c) => toWorldPoint(c, activeTransform)),
        });
      });
      idx += 1;
    }
  }
  return lines;
}
export function attachStopsToLine(line, stops) {
  const attached = [];
  for (const stop of stops) {
    const idMatches =
      stop.routeId !== undefined && stop.routeId === line.routeId;
    const nameMatches =
      stop.routeId === undefined &&
      stop.routeName !== undefined &&
      stop.routeName === line.name;
    const proj = projectPointOntoPolyline(stop.point, line.points);
    if (!proj) continue;
    if (
      idMatches ||
      nameMatches ||
      proj.distanceM <= TRANSIT_STOP_ATTACH_MAX_M
    ) {
      attached.push({
        stop,
        nodeId: `__stop_${line.key}_${stop.id}_${attached.length}`,
        alongM: proj.alongM,
        pointOnLine: proj.point,
      });
    }
  }
  attached.sort((a, b) => a.alongM - b.alongM);
  const deduped = [];
  for (const item of attached) {
    const last = deduped[deduped.length - 1];
    if (last && Math.abs(item.alongM - last.alongM) < 0.5) continue;
    deduped.push(item);
  }
  return deduped;
}
export function slicePolylineByDistance(polyline, startM, endM) {
  const pts = [];
  const pushUnique = (pt) => {
    const last = pts[pts.length - 1];
    if (!last || distance3D(last, pt) > ROUTING_EPSILON) pts.push(pt);
  };
  let cumulative = 0;
  for (let i = 0; i < polyline.length - 1; i += 1) {
    const a = polyline[i];
    const b = polyline[i + 1];
    const segLen = distance3D(a, b);
    const segEnd = cumulative + segLen;
    if (segEnd >= startM && cumulative <= endM && segLen > ROUTING_EPSILON) {
      const t0 = Math.max(0, Math.min(1, (startM - cumulative) / segLen));
      const t1 = Math.max(0, Math.min(1, (endM - cumulative) / segLen));
      pushUnique(lerpWorld(a, b, t0));
      pushUnique(lerpWorld(a, b, t1));
    }
    cumulative = segEnd;
  }
  return pts.length >= 2 ? pts : [polyline[0], polyline[polyline.length - 1]];
}
export function buildTransitLegs(edges) {
  const legs = [];
  let i = 0;
  while (i < edges.length) {
    const first = edges[i];
    const group = [first];
    i += 1;
    while (i < edges.length) {
      const curr = edges[i];
      if (
        curr.mode === first.mode &&
        (first.mode === "walking" || curr.routeKey === first.routeKey)
      ) {
        group.push(curr);
        i += 1;
      } else {
        break;
      }
    }
    const pts = [];
    let dist = 0;
    let dur = 0;
    for (const edge of group) {
      dist += edge.lengthM;
      dur += edge.durationSec;
      for (let k = 0; k < edge.points.length; k += 1) {
        const pt = edge.points[k];
        if (
          pts.length > 0 &&
          k === 0 &&
          distance3D(pts[pts.length - 1], pt) <= ROUTING_EPSILON
        ) {
          continue;
        }
        pts.push(pt);
      }
    }
    if (first.mode === "transit") {
      const last = group[group.length - 1];
      legs.push({
        firstEdgeId: first.id,
        leg: {
          mode: "transit",
          points: pts,
          distanceM: dist,
          durationSec: dur,
          lineName: first.lineName,
          color: first.color,
          departureStopName: first.fromStopName,
          arrivalStopName: last.toStopName,
          stopCount: group.length,
        },
      });
    } else {
      legs.push({
        firstEdgeId: first.id,
        leg: {
          mode: "walking",
          points: pts,
          distanceM: dist,
          durationSec: dur,
        },
      });
    }
  }
  return legs;
}
export function buildTransitSteps(builtLegs) {
  const steps = [];
  let hasBoarded = false;
  for (let i = 0; i < builtLegs.length; i += 1) {
    const { leg, firstEdgeId } = builtLegs[i];
    const startPt = leg.points[0];
    const endPt = leg.points[leg.points.length - 1];
    if (leg.mode === "walking") {
      const nextLeg = builtLegs[i + 1]?.leg;
      const instruction = formatTransitWalkingInstruction(nextLeg, i);
      steps.push({
        index: steps.length,
        maneuver: i === 0 ? "depart" : "straight",
        distanceM: leg.distanceM,
        instruction,
        point: startPt,
        turnAngleDeg: 0,
        travelMode: "walking",
        edgeId: firstEdgeId,
      });
      continue;
    }
    const dep = leg.departureStopName ?? "停留所";
    const arr = leg.arrivalStopName ?? "停留所";
    const lineName = leg.lineName ?? "路線";
    const isTransfer = hasBoarded;
    hasBoarded = true;
    steps.push({
      index: steps.length,
      maneuver: isTransfer ? "transfer-transit" : "board-transit",
      distanceM: leg.distanceM,
      instruction: isTransfer
        ? `「${dep}」から「${lineName}」に乗り換え`
        : `「${dep}」から「${lineName}」に乗車`,
      point: startPt,
      turnAngleDeg: 0,
      travelMode: "transit",
      transitLineName: lineName,
      transitColor: leg.color,
      departureStopName: dep,
      arrivalStopName: arr,
      stopCount: leg.stopCount,
      edgeId: firstEdgeId,
    });
    steps.push({
      index: steps.length,
      maneuver: "alight-transit",
      distanceM: 0,
      instruction: `「${arr}」で降車`,
      point: endPt,
      turnAngleDeg: 0,
      travelMode: "transit",
      transitLineName: lineName,
      transitColor: leg.color,
      arrivalStopName: arr,
      edgeId: firstEdgeId,
    });
  }
  const lastLeg = builtLegs[builtLegs.length - 1]?.leg;
  const lastPt = lastLeg?.points[lastLeg.points.length - 1] ?? {
    x: 0,
    y: 0,
    z: 0,
  };
  steps.push({
    index: steps.length,
    maneuver: "arrive",
    distanceM: 0,
    instruction: "目的地に到着します",
    point: lastPt,
    turnAngleDeg: 0,
    travelMode: "walking",
    edgeId: builtLegs[builtLegs.length - 1]?.firstEdgeId,
  });
  return steps;
}
function extractTransitGeometryLines(geometry) {
  if (geometry.type === "LineString") return [geometry.coordinates];
  if (geometry.type === "MultiLineString") return geometry.coordinates;
  return [];
}
function formatTransitWalkingInstruction(nextLeg, stepIndex) {
  if (nextLeg?.mode === "transit" && nextLeg.departureStopName) {
    return `「${nextLeg.departureStopName}」まで歩きます`;
  }
  return stepIndex === 0 ? "出発します" : "目的地まで歩きます";
}
function projectPointOntoPolyline(point, polyline) {
  if (polyline.length < 2) return null;
  let best = null;
  let cumulative = 0;
  for (let i = 0; i < polyline.length - 1; i += 1) {
    const a = polyline[i];
    const b = polyline[i + 1];
    const segLen = distance3D(a, b);
    const proj = projectPointToSegment2D(point, a, b);
    if (!best || proj.distanceM < best.distanceM) {
      best = {
        point: { x: proj.x, y: a.y + (b.y - a.y) * proj.t, z: proj.z },
        alongM: cumulative + segLen * proj.t,
        distanceM: proj.distanceM,
      };
    }
    cumulative += segLen;
  }
  return best;
}
function toWorldPoint(pos, transform) {
  if (transform) {
    return geoToWorld(
      { lon: pos[0], lat: pos[1], alt: pos[2] ?? 0 },
      transform,
    );
  }
  return { x: pos[0], z: pos[1], y: pos[2] ?? 0 };
}
function lerpWorld(a, b, t) {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
}
function pickString(value) {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}
