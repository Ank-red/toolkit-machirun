import { geoToWorld, isPlanarWorldGeoJson } from "./geo.js";
import { isMapLayerCategory } from "./layers.js";
export const DEFAULT_MAX_SNAP_DISTANCE_M = 200;
const ENDPOINT_CATEGORY_PRIORITY = {
  "bus-stop": 5,
  public: 4,
  tourism: 3,
  landmark: 2,
  shop: 1,
  building: 0,
};
export function extractNamedRouteEndpoints(
  layers,
  roadGraph,
  transform,
  maxSnapDistanceM = DEFAULT_MAX_SNAP_DISTANCE_M,
) {
  if (roadGraph.nodes.length === 0) return [];
  const limitM =
    Number.isFinite(maxSnapDistanceM) && maxSnapDistanceM > 0
      ? maxSnapDistanceM
      : DEFAULT_MAX_SNAP_DISTANCE_M;
  const bestByNodeId = new Map();
  for (const layer of layers) {
    const isPlanar = isPlanarWorldGeoJson(layer.collection);
    for (const feature of layer.collection.features) {
      const rawName = feature.properties.name;
      if (typeof rawName !== "string") continue;
      const label = rawName.trim();
      if (label.length === 0) continue;
      const category = isMapLayerCategory(feature.properties.category)
        ? feature.properties.category
        : layer.entry.category;
      const priority = ENDPOINT_CATEGORY_PRIORITY[category];
      if (priority === undefined) continue;
      const nearest = findNearestRoadNode(
        feature,
        roadGraph,
        transform,
        limitM,
        isPlanar,
      );
      if (!nearest) continue;
      const current = bestByNodeId.get(nearest.nodeId);
      if (
        !current ||
        priority > current.priority ||
        (priority === current.priority && nearest.distM < current.distM) ||
        (priority === current.priority &&
          nearest.distM === current.distM &&
          label.localeCompare(current.label, "ja") < 0)
      ) {
        bestByNodeId.set(nearest.nodeId, {
          label,
          category,
          priority,
          distM: nearest.distM,
        });
      }
    }
  }
  return [...bestByNodeId.entries()]
    .sort((a, b) =>
      b[1].priority !== a[1].priority
        ? b[1].priority - a[1].priority
        : a[1].label.localeCompare(b[1].label, "ja"),
    )
    .map(([id, meta]) => ({ id, label: meta.label, category: meta.category }));
}
export function resolveFeatureNearestRoadNodeId(
  feature,
  roadGraph,
  transform,
  maxSnapDistanceM = DEFAULT_MAX_SNAP_DISTANCE_M,
) {
  const limitM =
    Number.isFinite(maxSnapDistanceM) && maxSnapDistanceM > 0
      ? maxSnapDistanceM
      : DEFAULT_MAX_SNAP_DISTANCE_M;
  const isPlanar = isPlanarWorldGeoJson({
    type: "FeatureCollection",
    features: [feature],
  });
  return (
    findNearestRoadNode(feature, roadGraph, transform, limitM, isPlanar)
      ?.nodeId ?? null
  );
}
function findNearestRoadNode(
  feature,
  roadGraph,
  transform,
  maxSnapDistanceM,
  isPlanar,
) {
  const anchor = extractFeatureAnchorPosition(feature);
  if (!anchor) return null;
  const worldPt = isPlanar
    ? { x: anchor[0], y: anchor[2] ?? 0, z: anchor[1] }
    : geoToWorld(
        { lon: anchor[0], lat: anchor[1], alt: anchor[2] ?? 0 },
        transform,
      );
  let bestId = null;
  let bestDist = maxSnapDistanceM;
  for (const node of roadGraph.nodes) {
    const dist = Math.hypot(node.x - worldPt.x, node.z - worldPt.z);
    if (dist <= bestDist) {
      bestDist = dist;
      bestId = node.id;
    }
  }
  return bestId !== null ? { nodeId: bestId, distM: bestDist } : null;
}
function extractFeatureAnchorPosition(feature) {
  const { geometry } = feature;
  switch (geometry.type) {
    case "Point":
      return geometry.coordinates;
    case "LineString":
      return (
        geometry.coordinates[Math.floor(geometry.coordinates.length / 2)] ??
        null
      );
    case "MultiLineString": {
      const line = geometry.coordinates.find((l) => l.length > 0);
      return line ? (line[Math.floor(line.length / 2)] ?? null) : null;
    }
    case "Polygon": {
      const ring = geometry.coordinates[0];
      if (!ring || ring.length === 0) return null;
      const lastIdx =
        ring.length > 1 &&
        ring[0][0] === ring[ring.length - 1][0] &&
        ring[0][1] === ring[ring.length - 1][1]
          ? ring.length - 1
          : ring.length;
      let sumLon = 0;
      let sumLat = 0;
      let sumAlt = 0;
      let hasAlt = false;
      for (let i = 0; i < lastIdx; i += 1) {
        const pos = ring[i];
        sumLon += pos[0];
        sumLat += pos[1];
        if (pos[2] !== undefined) {
          sumAlt += pos[2];
          hasAlt = true;
        }
      }
      const count = Math.max(1, lastIdx);
      return hasAlt
        ? [sumLon / count, sumLat / count, sumAlt / count]
        : [sumLon / count, sumLat / count];
    }
  }
}
