import { geoToWorld, isPlanarWorldGeoJson } from "./geo.js";
const EXTRACT_EPSILON = 0.000001;
function parseFinitePositive(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}
function parseNonEmptyString(value) {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
function parseFeaturePolylineProps(properties, defaultOneWay) {
  const widthM =
    typeof properties.widthM === "number" && Number.isFinite(properties.widthM)
      ? properties.widthM
      : undefined;
  const supportCount =
    typeof properties.supportCount === "number" &&
    Number.isFinite(properties.supportCount) &&
    properties.supportCount >= 0
      ? properties.supportCount
      : undefined;
  return {
    oneWay:
      typeof properties.oneWay === "boolean"
        ? properties.oneWay
        : defaultOneWay,
    ...(widthM !== undefined ? { widthM } : {}),
    ...(parseNonEmptyString(properties.name)
      ? { name: parseNonEmptyString(properties.name) }
      : {}),
    ...(parseRoadClass(properties.roadClass)
      ? { roadClass: parseRoadClass(properties.roadClass) }
      : {}),
    ...(parseAllowedModes(properties.allowedModes)
      ? { allowedModes: parseAllowedModes(properties.allowedModes) }
      : {}),
    ...(parseFinitePositive(properties.speedLimitKmh) !== undefined
      ? { speedLimitKmh: parseFinitePositive(properties.speedLimitKmh) }
      : {}),
    ...(supportCount !== undefined ? { supportCount } : {}),
    ...((parseNonEmptyString(properties.routeId) ??
    parseNonEmptyString(properties.RouteId))
      ? {
          routeId:
            parseNonEmptyString(properties.routeId) ??
            parseNonEmptyString(properties.RouteId),
        }
      : {}),
    ...((parseNonEmptyString(properties.routeColor) ??
    parseNonEmptyString(properties.color))
      ? {
          routeColor:
            parseNonEmptyString(properties.routeColor) ??
            parseNonEmptyString(properties.color),
        }
      : {}),
    structureInfo: parseRoadStructure(
      properties.structure,
      properties.isTunnel,
    ),
    ...(properties.junction === "roundabout" ? { junction: "roundabout" } : {}),
  };
}
function extractGeometryLineLists(geometry) {
  if (geometry.type === "LineString") return [geometry.coordinates];
  if (geometry.type === "MultiLineString") return geometry.coordinates;
  return [];
}
function buildRawPolylineItem(layerId, points, parsed) {
  const { structureInfo } = parsed;
  return {
    layerId,
    points,
    oneWay: parsed.oneWay,
    isTunnel: structureInfo.isTunnel,
    ...(structureInfo.structure ? { structure: structureInfo.structure } : {}),
    ...(structureInfo.isTunnelOutput !== undefined
      ? { isTunnelOutput: structureInfo.isTunnelOutput }
      : {}),
    ...(parsed.junction ? { junction: parsed.junction } : {}),
    ...(parsed.widthM !== undefined ? { widthM: parsed.widthM } : {}),
    ...(parsed.name ? { name: parsed.name } : {}),
    ...(parsed.roadClass ? { roadClass: parsed.roadClass } : {}),
    ...(parsed.allowedModes ? { allowedModes: parsed.allowedModes } : {}),
    ...(parsed.speedLimitKmh !== undefined
      ? { speedLimitKmh: parsed.speedLimitKmh }
      : {}),
    ...(parsed.supportCount !== undefined
      ? { supportCount: parsed.supportCount }
      : {}),
    ...(parsed.routeId ? { routeId: parsed.routeId } : {}),
    ...(parsed.routeColor ? { routeColor: parsed.routeColor } : {}),
  };
}
export function extractPolylines(inputs, options, defaultOneWay) {
  const result = [];
  for (const input of inputs) {
    const activeTransform =
      options.coordinateTransform !== undefined &&
      !isPlanarWorldGeoJson(input.collection)
        ? options.coordinateTransform
        : undefined;
    for (const feature of input.collection.features) {
      const { geometry, properties } = feature;
      if (
        properties.category === "railway" ||
        properties.featureKind === "railway"
      ) {
        continue;
      }
      const lineLists = extractGeometryLineLists(geometry);
      if (lineLists.length === 0) continue;
      const parsed = parseFeaturePolylineProps(properties, defaultOneWay);
      for (const line of lineLists) {
        const pts = convertPositionsToWorld(line, activeTransform);
        if (pts.length >= 2) {
          result.push(buildRawPolylineItem(input.layerId, pts, parsed));
        }
      }
    }
  }
  return result;
}
export function pushEdgeIfValid(params) {
  const { edges, fromId, toId, points, poly, computeLength } = params;
  if (fromId === toId || points.length < 2) return;
  const lengthM = computeLength(points);
  if (lengthM <= EXTRACT_EPSILON) return;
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
export function intersectSegments2D(a1, a2, b1, b2) {
  const dax = a2.x - a1.x;
  const daz = a2.z - a1.z;
  const dbx = b2.x - b1.x;
  const dbz = b2.z - b1.z;
  const denom = dax * dbz - daz * dbx;
  if (Math.abs(denom) <= EXTRACT_EPSILON) return null;
  const rx = b1.x - a1.x;
  const rz = b1.z - a1.z;
  const ta = (rx * dbz - rz * dbx) / denom;
  const tb = (rx * daz - rz * dax) / denom;
  if (
    ta < -EXTRACT_EPSILON ||
    ta > 1 + EXTRACT_EPSILON ||
    tb < -EXTRACT_EPSILON ||
    tb > 1 + EXTRACT_EPSILON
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
function convertPositionsToWorld(positions, transform) {
  if (!transform) {
    return positions.map((pos) => ({ x: pos[0], z: pos[1], y: pos[2] ?? 0 }));
  }
  return positions.map((pos) =>
    geoToWorld({ lon: pos[0], lat: pos[1], alt: pos[2] ?? 0 }, transform),
  );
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
