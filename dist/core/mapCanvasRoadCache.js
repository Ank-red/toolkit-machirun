import { computeViewportMetersPerPixel } from "./geo.js";
import { FOOTWAY_MIN_ZOOM } from "./geoHitTest.js";
import { getFeatureGeoBounds, intersectsGeoBounds } from "./mapCanvasBounds.js";
const roadLayerCache = new WeakMap();
const MAX_WORLD_ROAD_WIDTH_PX = 72;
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
    const structure = resolveCachedRoadStructure(
      feature.properties.structure,
      feature.properties.isTunnel,
    );
    const isTunnel =
      feature.properties.isTunnel === true || structure === "tunnel";
    const rawWidthM = feature.properties.widthM;
    const featureWidthM =
      typeof rawWidthM === "number" &&
      Number.isFinite(rawWidthM) &&
      rawWidthM > 0
        ? rawWidthM
        : undefined;
    const target = selectRoadSegmentBucket(feature, isTunnel, {
      tunnelSegments,
      surfaceSegments,
      railwaySegments,
    });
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
        ...(featureWidthM !== undefined ? { featureWidthM } : {}),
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
          ...(featureWidthM !== undefined ? { featureWidthM } : {}),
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
  const metersPerPx = computeViewportMetersPerPixel(vp);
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
      width: resolveRoadSegmentWidthPx(seg, defaultWidth, metersPerPx),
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
function resolveCachedRoadStructure(rawStructure, rawIsTunnel) {
  if (
    rawStructure === "surface" ||
    rawStructure === "bridge" ||
    rawStructure === "tunnel"
  ) {
    return rawStructure;
  }
  return rawIsTunnel === true ? "tunnel" : "surface";
}
function selectRoadSegmentBucket(feature, isTunnel, buckets) {
  if (isRailwayFeature(feature)) return buckets.railwaySegments;
  return isTunnel ? buckets.tunnelSegments : buckets.surfaceSegments;
}
function roadClassRank(roadClass) {
  if (roadClass === "footway") return 0;
  if (roadClass === "street") return 1;
  if (roadClass === "transit") return 2;
  return 3;
}
function resolveMinWorldRoadWidthPx(roadClass, defaultWidth) {
  if (roadClass === "arterial") return 3.6;
  if (roadClass === "footway") return 1.5;
  return Math.max(2.2, defaultWidth * 0.8);
}
function resolveFallbackRoadWidthPx(roadClass, defaultWidth) {
  if (roadClass === "arterial") return Math.max(defaultWidth + 2, 5.5);
  if (roadClass === "footway") return 1.5;
  return defaultWidth;
}
function resolveRoadSegmentWidthPx(seg, defaultWidth, metersPerPx) {
  if (
    seg.featureStrokeWidth !== undefined &&
    Number.isFinite(seg.featureStrokeWidth) &&
    seg.featureStrokeWidth > 0
  ) {
    return seg.featureStrokeWidth;
  }
  if (
    seg.featureWidthM !== undefined &&
    Number.isFinite(metersPerPx) &&
    metersPerPx > 0
  ) {
    const minClassPx = resolveMinWorldRoadWidthPx(seg.roadClass, defaultWidth);
    const worldPx = Math.min(
      MAX_WORLD_ROAD_WIDTH_PX,
      seg.featureWidthM / metersPerPx,
    );
    return Math.max(minClassPx, worldPx);
  }
  return resolveFallbackRoadWidthPx(seg.roadClass, defaultWidth);
}
