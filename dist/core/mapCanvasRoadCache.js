import { FOOTWAY_MIN_ZOOM } from "./geoHitTest.js";
import { getFeatureGeoBounds, intersectsGeoBounds } from "./mapCanvasBounds.js";
const roadLayerCache = new WeakMap();
export function isRailwayFeature(feature, layerCategory) {
  return (
    layerCategory === "railway" ||
    feature.properties.category === "railway" ||
    feature.properties.featureKind === "railway"
  );
}
export function getCachedRoadLayerData(collection) {
  const cached = roadLayerCache.get(collection);
  if (cached) return cached;
  const tunnelSegments = [];
  const surfaceSegments = [];
  const railwaySegments = [];
  for (const feature of collection.features) {
    const rawClass = feature.properties.roadClass;
    const roadClass =
      rawClass === "arterial" ||
      rawClass === "street" ||
      rawClass === "footway" ||
      rawClass === "transit"
        ? rawClass
        : "street";
    const rawStructure = feature.properties.structure;
    const structure =
      rawStructure === "surface" ||
      rawStructure === "bridge" ||
      rawStructure === "tunnel"
        ? rawStructure
        : feature.properties.isTunnel === true
          ? "tunnel"
          : "surface";
    const isTunnel =
      feature.properties.isTunnel === true || structure === "tunnel";
    const target = isRailwayFeature(feature)
      ? railwaySegments
      : isTunnel
        ? tunnelSegments
        : surfaceSegments;
    const { geometry } = feature;
    if (geometry.type === "LineString") {
      target.push({
        feature,
        coords: geometry.coordinates,
        roadClass,
        structure,
        isTunnel,
        featureColor: feature.properties.color,
        featureStrokeWidth: feature.properties.strokeWidth,
        name: feature.properties.name,
      });
    } else if (geometry.type === "MultiLineString") {
      geometry.coordinates.forEach((line, idx) => {
        target.push({
          feature,
          coords: line,
          roadClass,
          structure,
          isTunnel,
          featureColor: feature.properties.color,
          featureStrokeWidth: feature.properties.strokeWidth,
          name: idx === 0 ? feature.properties.name : undefined,
        });
      });
    }
  }
  tunnelSegments.sort(
    (a, b) => roadClassRank(a.roadClass) - roadClassRank(b.roadClass),
  );
  surfaceSegments.sort(
    (a, b) => roadClassRank(a.roadClass) - roadClassRank(b.roadClass),
  );
  const data = {
    tunnelSegments,
    surfaceSegments,
    railwaySegments,
  };
  roadLayerCache.set(collection, data);
  return data;
}
export function resolveVisibleRoadSegments(params) {
  const {
    cachedSegments,
    vp,
    viewportBounds,
    layerId,
    layerColor,
    defaultWidth,
    selectedFeature,
    selectedLayerId,
  } = params;
  const visible = [];
  for (const seg of cachedSegments) {
    const featureBounds = getFeatureGeoBounds(seg.feature);
    if (!featureBounds || !intersectsGeoBounds(featureBounds, viewportBounds)) {
      continue;
    }
    const isSelected = isSameFeature(
      selectedFeature,
      seg.feature,
      selectedLayerId,
      layerId,
    );
    if (
      seg.roadClass === "footway" &&
      !isSelected &&
      vp.zoom < FOOTWAY_MIN_ZOOM
    ) {
      continue;
    }
    visible.push({
      coords: seg.coords,
      roadClass: seg.roadClass,
      structure: seg.structure,
      isTunnel: seg.isTunnel,
      color: seg.featureColor ?? layerColor,
      width:
        seg.featureStrokeWidth ??
        (seg.roadClass === "arterial"
          ? Math.max(defaultWidth + 2, 5.5)
          : seg.roadClass === "footway"
            ? 1.5
            : defaultWidth),
      isSelected,
      name: seg.name,
    });
  }
  return visible;
}
export function isSameFeature(
  selected,
  candidate,
  selectedLayerId,
  candidateLayerId,
) {
  if (selected === null) return false;
  if (selected === candidate) return true;
  if (selected.id === undefined || selected.id !== candidate.id) return false;
  if (
    selectedLayerId !== undefined &&
    selectedLayerId !== null &&
    candidateLayerId !== undefined
  ) {
    return selectedLayerId === candidateLayerId;
  }
  const selPropLayer =
    typeof selected.properties.layerId === "string"
      ? selected.properties.layerId
      : undefined;
  const candPropLayer =
    typeof candidate.properties.layerId === "string"
      ? candidate.properties.layerId
      : candidateLayerId;
  if (selPropLayer !== undefined && candPropLayer !== undefined) {
    return selPropLayer === candPropLayer;
  }
  return false;
}
function roadClassRank(roadClass) {
  if (roadClass === "footway") return 0;
  if (roadClass === "street") return 1;
  if (roadClass === "transit") return 2;
  return 3;
}
