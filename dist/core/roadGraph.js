import { geoToWorld, isPlanarWorldGeoJson } from "./geo.js";
export const DEFAULT_SNAP_TOLERANCE_M = 1.5;
export const DEFAULT_GRADE_SEPARATION_M = 2.5;
export const ROUTING_EPSILON = 0.000001;
export function buildRoadGraphFromGeoJson(inputs, options = {}) {
  const snapToleranceM = Math.max(
    0.01,
    options.snapToleranceM ?? DEFAULT_SNAP_TOLERANCE_M,
  );
  const gradeSeparationM = Math.max(
    0.01,
    options.gradeSeparationM ?? DEFAULT_GRADE_SEPARATION_M,
  );
  const defaultOneWay = options.defaultOneWay ?? false;
  const polylines = extractPolylines(inputs, options, defaultOneWay);
  const nodes = [];
  const getOrCreateNode = (p, layerId, allowedNodeIds) => {
    let best = null;
    let bestDist = snapToleranceM;
    for (const node of nodes) {
      if (allowedNodeIds && !allowedNodeIds.has(node.id)) continue;
      if (Math.abs(node.y - p.y) > gradeSeparationM) continue;
      const d = Math.hypot(node.x - p.x, node.z - p.z);
      if (d <= bestDist) {
        bestDist = d;
        best = node;
      }
    }
    if (best) return best;
    const created = {
      id: `n${nodes.length}`,
      x: p.x,
      y: p.y,
      z: p.z,
      layerId,
    };
    nodes.push(created);
    allowedNodeIds?.add(created.id);
    return created;
  };
  const polylineSplits = new Map();
  const addSplit = (polyIdx, segIndex, t, nodeId) => {
    const list = polylineSplits.get(polyIdx) ?? [];
    if (
      !list.some(
        (item) =>
          item.segIndex === segIndex &&
          (item.nodeId === nodeId || Math.abs(item.t - t) < ROUTING_EPSILON),
      )
    ) {
      list.push({ segIndex, t, nodeId });
      polylineSplits.set(polyIdx, list);
    }
  };
  const tunnelNodeIds = new Set();
  const nonTunnelNodeIds = new Set();
  const endpointNodeIds = polylines.map((poly) => {
    const start = getOrCreateNode(poly.points[0], poly.layerId).id;
    const end = getOrCreateNode(
      poly.points[poly.points.length - 1],
      poly.layerId,
    ).id;
    const bucket = poly.isTunnel ? tunnelNodeIds : nonTunnelNodeIds;
    bucket.add(start);
    bucket.add(end);
    return { start, end };
  });
  collectTJunctionSplits(
    polylines,
    nodes,
    tunnelNodeIds,
    nonTunnelNodeIds,
    snapToleranceM,
    gradeSeparationM,
    addSplit,
  );
  collectCrossingSplits(
    polylines,
    tunnelNodeIds,
    nonTunnelNodeIds,
    gradeSeparationM,
    getOrCreateNode,
    addSplit,
  );
  collectIntermediateVertexSnaps(
    polylines,
    endpointNodeIds,
    tunnelNodeIds,
    nonTunnelNodeIds,
    snapToleranceM,
    gradeSeparationM,
    getOrCreateNode,
    addSplit,
  );
  const nodeMap = new Map();
  for (const n of nodes) nodeMap.set(n.id, n);
  const edges = buildEdgesFromPolylines(
    polylines,
    endpointNodeIds,
    polylineSplits,
    nodeMap,
  );
  return {
    schemaVersion: 1,
    nodes: nodes.map((n) => ({
      id: n.id,
      x: n.x,
      z: n.z,
      y: n.y,
      layerId: n.layerId,
    })),
    edges,
  };
}
export function distance3D(a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
}
export function computePolylineLength3D(points) {
  let len = 0;
  for (let i = 1; i < points.length; i += 1) {
    len += distance3D(points[i - 1], points[i]);
  }
  return len;
}
export function nodeToPoint(node) {
  return { x: node.x, y: node.y, z: node.z };
}
export function getEdgePoints(edge, nodeMap) {
  if (edge.points && edge.points.length >= 2) {
    return edge.points;
  }
  const from = nodeMap.get(edge.from);
  const to = nodeMap.get(edge.to);
  if (!from || !to) return [];
  return [nodeToPoint(from), nodeToPoint(to)];
}
export function projectPointToSegment2D(p, a, b) {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const lenSq = dx * dx + dz * dz;
  if (lenSq <= ROUTING_EPSILON) {
    return {
      x: a.x,
      z: a.z,
      t: 0,
      distanceM: Math.hypot(p.x - a.x, p.z - a.z),
    };
  }
  const rawT = ((p.x - a.x) * dx + (p.z - a.z) * dz) / lenSq;
  const t = Math.min(1, Math.max(0, rawT));
  const x = a.x + t * dx;
  const z = a.z + t * dz;
  return { x, z, t, distanceM: Math.hypot(p.x - x, p.z - z) };
}
function collectTJunctionSplits(
  polylines,
  nodes,
  tunnelNodeIds,
  nonTunnelNodeIds,
  snapToleranceM,
  gradeSeparationM,
  addSplit,
) {
  for (let pIdx = 0; pIdx < polylines.length; pIdx += 1) {
    const poly = polylines[pIdx];
    const allowedNodeIds = poly.isTunnel ? tunnelNodeIds : nonTunnelNodeIds;
    for (let s = 0; s < poly.points.length - 1; s += 1) {
      const a = poly.points[s];
      const b = poly.points[s + 1];
      for (const node of nodes) {
        if (!allowedNodeIds.has(node.id)) continue;
        const proj = projectPointToSegment2D(node, a, b);
        const normalized = normalizePolylineSplit(
          s,
          proj.t,
          poly.points.length,
        );
        if (!normalized) continue;
        const interpY = a.y + (b.y - a.y) * proj.t;
        if (
          Math.abs(node.y - interpY) <= gradeSeparationM &&
          proj.distanceM <= snapToleranceM
        ) {
          addSplit(pIdx, normalized.segIndex, normalized.t, node.id);
        }
      }
    }
  }
}
function collectCrossingSplits(
  polylines,
  tunnelNodeIds,
  nonTunnelNodeIds,
  gradeSeparationM,
  getOrCreateScopedNode,
  addSplit,
) {
  for (let i = 0; i < polylines.length; i += 1) {
    const polyA = polylines[i];
    const allowedNodeIds = polyA.isTunnel ? tunnelNodeIds : nonTunnelNodeIds;
    for (let j = i + 1; j < polylines.length; j += 1) {
      const polyB = polylines[j];
      if (polyA.isTunnel !== polyB.isTunnel) continue;
      for (let sa = 0; sa < polyA.points.length - 1; sa += 1) {
        const a1 = polyA.points[sa];
        const a2 = polyA.points[sa + 1];
        for (let sb = 0; sb < polyB.points.length - 1; sb += 1) {
          const b1 = polyB.points[sb];
          const b2 = polyB.points[sb + 1];
          const hit = intersectSegments2D(a1, a2, b1, b2);
          if (!hit) continue;
          const yA = a1.y + (a2.y - a1.y) * hit.ta;
          const yB = b1.y + (b2.y - b1.y) * hit.tb;
          if (Math.abs(yA - yB) > gradeSeparationM) {
            continue;
          }
          const normA = normalizePolylineSplit(sa, hit.ta, polyA.points.length);
          const normB = normalizePolylineSplit(sb, hit.tb, polyB.points.length);
          if (!normA && !normB) continue;
          const node = getOrCreateScopedNode(
            { x: hit.x, y: (yA + yB) * 0.5, z: hit.z },
            polyA.layerId,
            allowedNodeIds,
          );
          if (normA) {
            addSplit(i, normA.segIndex, normA.t, node.id);
          }
          if (normB) {
            addSplit(j, normB.segIndex, normB.t, node.id);
          }
        }
      }
    }
  }
}
function collectIntermediateVertexSnaps(
  polylines,
  endpointNodeIds,
  tunnelNodeIds,
  nonTunnelNodeIds,
  snapToleranceM,
  gradeSeparationM,
  getOrCreateScopedNode,
  addSplit,
) {
  for (let i = 0; i < polylines.length; i += 1) {
    const polyA = polylines[i];
    if (polyA.points.length < 3) continue;
    const allowedNodeIds = polyA.isTunnel ? tunnelNodeIds : nonTunnelNodeIds;
    for (let j = 0; j < polylines.length; j += 1) {
      if (i === j) continue;
      const polyB = polylines[j];
      if (polyA.isTunnel !== polyB.isTunnel) continue;
      for (let va = 1; va < polyA.points.length - 1; va += 1) {
        const pt = polyA.points[va];
        for (let sb = 0; sb < polyB.points.length - 1; sb += 1) {
          const b1 = polyB.points[sb];
          const b2 = polyB.points[sb + 1];
          const proj = projectPointToSegment2D(pt, b1, b2);
          if (proj.distanceM > snapToleranceM) continue;
          const interpY = b1.y + (b2.y - b1.y) * proj.t;
          if (Math.abs(pt.y - interpY) > gradeSeparationM) continue;
          const normB = normalizePolylineSplit(sb, proj.t, polyB.points.length);
          if (!normB) {
            const endNodeId =
              sb === 0 && proj.t <= ROUTING_EPSILON
                ? endpointNodeIds[j].start
                : endpointNodeIds[j].end;
            addSplit(i, va - 1, 1, endNodeId);
            continue;
          }
          const node = getOrCreateScopedNode(pt, polyA.layerId, allowedNodeIds);
          addSplit(i, va - 1, 1, node.id);
          addSplit(j, normB.segIndex, normB.t, node.id);
        }
      }
    }
  }
}
function normalizePolylineSplit(segIndex, t, pointCount) {
  const lastSegIndex = pointCount - 2;
  if (segIndex === 0 && t <= ROUTING_EPSILON) return null;
  if (segIndex === lastSegIndex && t >= 1 - ROUTING_EPSILON) return null;
  if (segIndex > 0 && t <= ROUTING_EPSILON) {
    return { segIndex: segIndex - 1, t: 1 };
  }
  if (segIndex < lastSegIndex && t >= 1 - ROUTING_EPSILON) {
    return { segIndex, t: 1 };
  }
  return { segIndex, t };
}
function buildEdgesFromPolylines(
  polylines,
  endpointNodeIds,
  polylineSplits,
  nodeMap,
) {
  const edges = [];
  for (let pIdx = 0; pIdx < polylines.length; pIdx += 1) {
    const poly = polylines[pIdx];
    const endpoints = endpointNodeIds[pIdx];
    const splits = (polylineSplits.get(pIdx) ?? []).sort((a, b) =>
      a.segIndex !== b.segIndex ? a.segIndex - b.segIndex : a.t - b.t,
    );
    const startNode = nodeMap.get(endpoints.start);
    let currentFromId = startNode.id;
    let currentPoints = [nodeToPoint(startNode)];
    let splitCursor = 0;
    for (let s = 0; s < poly.points.length - 1; s += 1) {
      const b = poly.points[s + 1];
      while (
        splitCursor < splits.length &&
        splits[splitCursor].segIndex === s
      ) {
        const split = splits[splitCursor];
        splitCursor += 1;
        if (split.nodeId === currentFromId) continue;
        const targetNode = nodeMap.get(split.nodeId);
        const targetPt = nodeToPoint(targetNode);
        if (
          distance3D(currentPoints[currentPoints.length - 1], targetPt) >
          ROUTING_EPSILON
        ) {
          currentPoints.push(targetPt);
        }
        pushEdgeIfValid(
          edges,
          currentFromId,
          targetNode.id,
          currentPoints,
          poly,
        );
        currentFromId = targetNode.id;
        currentPoints = [targetPt];
      }
      if (s < poly.points.length - 2) {
        if (
          distance3D(currentPoints[currentPoints.length - 1], b) >
          ROUTING_EPSILON
        ) {
          currentPoints.push(b);
        }
      } else {
        const endNode = nodeMap.get(endpoints.end);
        const endPt = nodeToPoint(endNode);
        if (
          distance3D(currentPoints[currentPoints.length - 1], endPt) >
          ROUTING_EPSILON
        ) {
          currentPoints.push(endPt);
        }
        pushEdgeIfValid(edges, currentFromId, endNode.id, currentPoints, poly);
      }
    }
  }
  return edges;
}
function extractPolylines(inputs, options, defaultOneWay) {
  const hasPlanarCoords =
    options.coordinateTransform !== undefined &&
    inputs.some((input) => isPlanarWorldGeoJson(input.collection));
  const activeTransform = hasPlanarCoords
    ? undefined
    : options.coordinateTransform;
  const result = [];
  for (const input of inputs) {
    for (const feature of input.collection.features) {
      const { geometry, properties } = feature;
      if (
        properties.category === "railway" ||
        properties.featureKind === "railway"
      ) {
        continue;
      }
      const oneWay =
        typeof properties.oneWay === "boolean"
          ? properties.oneWay
          : defaultOneWay;
      const widthM =
        typeof properties.widthM === "number" &&
        Number.isFinite(properties.widthM)
          ? properties.widthM
          : undefined;
      const name =
        typeof properties.name === "string" && properties.name.length > 0
          ? properties.name
          : undefined;
      const roadClass = parseRoadClass(properties.roadClass);
      const allowedModes = parseAllowedModes(properties.allowedModes);
      const speedLimitKmh =
        typeof properties.speedLimitKmh === "number" &&
        Number.isFinite(properties.speedLimitKmh) &&
        properties.speedLimitKmh > 0
          ? properties.speedLimitKmh
          : undefined;
      const supportCount =
        typeof properties.supportCount === "number" &&
        Number.isFinite(properties.supportCount) &&
        properties.supportCount >= 0
          ? properties.supportCount
          : undefined;
      const routeId =
        typeof properties.routeId === "string" && properties.routeId.length > 0
          ? properties.routeId
          : typeof properties.RouteId === "string" &&
              properties.RouteId.length > 0
            ? properties.RouteId
            : undefined;
      const routeColor =
        typeof properties.routeColor === "string" &&
        properties.routeColor.length > 0
          ? properties.routeColor
          : typeof properties.color === "string" && properties.color.length > 0
            ? properties.color
            : undefined;
      const structureInfo = parseRoadStructure(
        properties.structure,
        properties.isTunnel,
      );
      const junction =
        properties.junction === "roundabout" ? "roundabout" : undefined;
      const lineLists =
        geometry.type === "LineString"
          ? [geometry.coordinates]
          : geometry.type === "MultiLineString"
            ? geometry.coordinates
            : [];
      for (const line of lineLists) {
        const pts = convertPositionsToWorld(line, activeTransform);
        if (pts.length >= 2) {
          result.push({
            layerId: input.layerId,
            points: pts,
            oneWay,
            isTunnel: structureInfo.isTunnel,
            ...(structureInfo.structure
              ? { structure: structureInfo.structure }
              : {}),
            ...(structureInfo.isTunnelOutput !== undefined
              ? { isTunnelOutput: structureInfo.isTunnelOutput }
              : {}),
            ...(junction ? { junction } : {}),
            ...(widthM !== undefined ? { widthM } : {}),
            ...(name ? { name } : {}),
            ...(roadClass ? { roadClass } : {}),
            ...(allowedModes ? { allowedModes } : {}),
            ...(speedLimitKmh !== undefined ? { speedLimitKmh } : {}),
            ...(supportCount !== undefined ? { supportCount } : {}),
            ...(routeId ? { routeId } : {}),
            ...(routeColor ? { routeColor } : {}),
          });
        }
      }
    }
  }
  return result;
}
function convertPositionsToWorld(positions, transform) {
  if (!transform) {
    return positions.map((pos) => ({ x: pos[0], z: pos[1], y: pos[2] ?? 0 }));
  }
  return positions.map((pos) =>
    geoToWorld({ lon: pos[0], lat: pos[1], alt: pos[2] ?? 0 }, transform),
  );
}
function pushEdgeIfValid(edges, fromId, toId, points, poly) {
  if (fromId === toId || points.length < 2) return;
  const lengthM = computePolylineLength3D(points);
  if (lengthM <= ROUTING_EPSILON) return;
  edges.push({
    id: `e${edges.length}`,
    from: fromId,
    to: toId,
    oneWay: poly.oneWay,
    lengthM,
    layerId: poly.layerId,
    points: [...points],
    ...(poly.widthM !== undefined ? { widthM: poly.widthM } : {}),
    ...(poly.name ? { name: poly.name } : {}),
    ...(poly.roadClass ? { roadClass: poly.roadClass } : {}),
    ...(poly.allowedModes ? { allowedModes: [...poly.allowedModes] } : {}),
    ...(poly.speedLimitKmh !== undefined
      ? { speedLimitKmh: poly.speedLimitKmh }
      : {}),
    ...(poly.supportCount !== undefined
      ? { supportCount: poly.supportCount }
      : {}),
    ...(poly.routeId ? { routeId: poly.routeId } : {}),
    ...(poly.routeColor ? { routeColor: poly.routeColor } : {}),
    ...(poly.structure ? { structure: poly.structure } : {}),
    ...(poly.isTunnelOutput !== undefined
      ? { isTunnel: poly.isTunnelOutput }
      : {}),
    ...(poly.junction ? { junction: poly.junction } : {}),
  });
}
function parseRoadStructure(rawStructure, rawIsTunnel) {
  const parsed =
    rawStructure === "surface" ||
    rawStructure === "bridge" ||
    rawStructure === "tunnel"
      ? rawStructure
      : undefined;
  if (parsed === "tunnel") {
    return { structure: "tunnel", isTunnel: true, isTunnelOutput: true };
  }
  if (rawIsTunnel === true) {
    return {
      structure: parsed ?? "tunnel",
      isTunnel: true,
      isTunnelOutput: true,
    };
  }
  if (rawIsTunnel === false) {
    return {
      ...(parsed ? { structure: parsed } : {}),
      isTunnel: false,
      isTunnelOutput: false,
    };
  }
  return { ...(parsed ? { structure: parsed } : {}), isTunnel: false };
}
function parseRoadClass(raw) {
  return raw === "arterial" ||
    raw === "street" ||
    raw === "footway" ||
    raw === "transit"
    ? raw
    : undefined;
}
function parseAllowedModes(raw) {
  if (!Array.isArray(raw)) return;
  const modes = [];
  for (const item of raw) {
    if (
      (item === "driving" || item === "transit" || item === "walking") &&
      !modes.includes(item)
    ) {
      modes.push(item);
    }
  }
  return modes.length > 0 ? modes : undefined;
}
function intersectSegments2D(a1, a2, b1, b2) {
  const dax = a2.x - a1.x;
  const daz = a2.z - a1.z;
  const dbx = b2.x - b1.x;
  const dbz = b2.z - b1.z;
  const denom = dax * dbz - daz * dbx;
  if (Math.abs(denom) <= ROUTING_EPSILON) return null;
  const rx = b1.x - a1.x;
  const rz = b1.z - a1.z;
  const ta = (rx * dbz - rz * dbx) / denom;
  const tb = (rx * daz - rz * dax) / denom;
  if (
    ta < -ROUTING_EPSILON ||
    ta > 1 + ROUTING_EPSILON ||
    tb < -ROUTING_EPSILON ||
    tb > 1 + ROUTING_EPSILON
  ) {
    return null;
  }
  const clampedTa = Math.min(1, Math.max(0, ta));
  const clampedTb = Math.min(1, Math.max(0, tb));
  return {
    x: a1.x + clampedTa * dax,
    z: a1.z + clampedTa * daz,
    ta: clampedTa,
    tb: clampedTb,
  };
}
