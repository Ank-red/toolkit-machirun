import { projectGeoToScreen } from "./geo.js";
export const MAP_FONT_FAMILY =
  '"Noto Sans JP Variable", "Noto Sans JP", sans-serif';
export const LABEL_PRIORITY = {
  selected: 100,
  route: 90,
  highlight: 80,
  majorPoi: 70,
  poi: 60,
  detailPoi: 50,
  road: 40,
};
export const FACILITY_LABEL_TIER_SPECS = {
  major: {
    tier: "major",
    minZoom: 10.5,
    priority: LABEL_PRIORITY.majorPoi,
    fontSizePx: 12,
    bold: true,
  },
  standard: {
    tier: "standard",
    minZoom: 13.5,
    priority: LABEL_PRIORITY.poi,
    fontSizePx: 11,
    bold: false,
  },
  detail: {
    tier: "detail",
    minZoom: 15,
    priority: LABEL_PRIORITY.detailPoi,
    fontSizePx: 10.5,
    bold: false,
  },
};
const MAJOR_FACILITY_SUFFIX_PATTERN =
  /(?:駅|市役所|区役所|町役場|村役場|庁舎|病院|総合病院|空港|港|フェリー乗り場|ターミナル|操車場|車両基地|車庫|消防署|警察署|図書館|博物館|美術館|大学)$/;
const DEFAULT_PADDING_PX = 3;
const LABEL_PRE_CULL_MARGIN_PX = 140;
export const MIN_LINE_LABEL_LENGTH_PX = 52;
export const ROAD_LABEL_MIN_SAME_TEXT_DISTANCE_PX = 220;
export const LABEL_MIN_ZOOM_BY_CATEGORY = {
  "bus-stop": 15,
  landmark: 10.5,
  railway: 10.5,
  public: 13.5,
  tourism: 13.5,
  shop: 13.5,
  "bus-route": 14,
  road: 15,
  building: 99,
  plaza: 99,
  custom: 15,
};
export function resolveFacilityLabelTier(category, properties) {
  if (
    properties.featureKind === "entrance" ||
    properties.importance === "detail" ||
    properties.tier === "detail"
  ) {
    return FACILITY_LABEL_TIER_SPECS.detail;
  }
  if (properties.importance === "major" || properties.tier === "major") {
    return FACILITY_LABEL_TIER_SPECS.major;
  }
  if (category === "landmark" || category === "railway") {
    return FACILITY_LABEL_TIER_SPECS.major;
  }
  const name =
    typeof properties.name === "string" ? properties.name.trim() : "";
  if (name.length > 0 && MAJOR_FACILITY_SUFFIX_PATTERN.test(name)) {
    return FACILITY_LABEL_TIER_SPECS.major;
  }
  if (category === "public" || category === "tourism" || category === "shop") {
    return FACILITY_LABEL_TIER_SPECS.standard;
  }
  return FACILITY_LABEL_TIER_SPECS.detail;
}
export function screenAabbOverlaps(a, b) {
  return (
    a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY
  );
}
export function computeLabelAabb(candidate, widthPx, heightPx) {
  const pad = candidate.paddingPx ?? DEFAULT_PADDING_PX;
  let minX = candidate.x;
  if (candidate.align === "center") {
    minX = candidate.x - widthPx * 0.5;
  } else if (candidate.align === "right" || candidate.align === "end") {
    minX = candidate.x - widthPx;
  }
  let minY = candidate.y;
  if (candidate.baseline === "middle") {
    minY = candidate.y - heightPx * 0.5;
  } else if (
    candidate.baseline === "bottom" ||
    candidate.baseline === "alphabetic"
  ) {
    minY = candidate.y - heightPx;
  }
  return {
    minX: minX - pad,
    minY: minY - pad,
    maxX: minX + widthPx + pad,
    maxY: minY + heightPx + pad,
  };
}

export class CanvasLabelQueue {
  #candidates = [];
  #viewportWidthPx;
  #viewportHeightPx;
  constructor(viewportWidthPx, viewportHeightPx) {
    this.#viewportWidthPx =
      viewportWidthPx !== undefined &&
      Number.isFinite(viewportWidthPx) &&
      viewportWidthPx >= 0
        ? viewportWidthPx
        : undefined;
    this.#viewportHeightPx =
      viewportHeightPx !== undefined &&
      Number.isFinite(viewportHeightPx) &&
      viewportHeightPx >= 0
        ? viewportHeightPx
        : undefined;
  }
  add(candidate) {
    const text = candidate.text.trim();
    if (text.length === 0) return;
    if (!Number.isFinite(candidate.x) || !Number.isFinite(candidate.y)) return;
    if (
      this.#viewportWidthPx !== undefined &&
      this.#viewportHeightPx !== undefined &&
      isOutsideLabelMargin(
        candidate.x,
        candidate.y,
        this.#viewportWidthPx,
        this.#viewportHeightPx,
      )
    ) {
      return;
    }
    this.#candidates.push({ ...candidate, text });
  }
  flush(ctx, viewportWidthPx, viewportHeightPx) {
    if (this.#candidates.length === 0) return 0;
    const ordered = [...this.#candidates].sort((a, b) =>
      b.priority !== a.priority ? b.priority - a.priority : 0,
    );
    const placed = [];
    let drawn = 0;
    ctx.save();
    ctx.lineJoin = "round";
    for (const item of ordered) {
      if (
        isOutsideLabelMargin(item.x, item.y, viewportWidthPx, viewportHeightPx)
      ) {
        continue;
      }
      ctx.font = item.font;
      const metrics = ctx.measureText(item.text);
      const heightPx = parseFontSizePx(item.font) * 1.25;
      const box = computeLabelAabb(item, metrics.width, heightPx);
      if (
        box.maxX < 0 ||
        box.minX > viewportWidthPx ||
        box.maxY < 0 ||
        box.minY > viewportHeightPx
      ) {
        continue;
      }
      if (placed.some((existing) => screenAabbOverlaps(existing.box, box))) {
        continue;
      }
      const cx = (box.minX + box.maxX) * 0.5;
      const cy = (box.minY + box.maxY) * 0.5;
      const minSameDist = item.minSameTextDistancePx;
      if (
        item.dedupeGroup !== undefined &&
        minSameDist !== undefined &&
        Number.isFinite(minSameDist) &&
        minSameDist > 0
      ) {
        const minDistSq = minSameDist * minSameDist;
        const duplicated = placed.some((existing) => {
          if (
            existing.dedupeGroup !== item.dedupeGroup ||
            existing.text !== item.text
          ) {
            return false;
          }
          const dx = existing.cx - cx;
          const dy = existing.cy - cy;
          return dx * dx + dy * dy < minDistSq;
        });
        if (duplicated) {
          continue;
        }
      }
      placed.push({
        box,
        dedupeGroup: item.dedupeGroup,
        text: item.text,
        cx,
        cy,
      });
      ctx.textAlign = item.align;
      ctx.textBaseline = item.baseline;
      ctx.strokeStyle = item.haloColor;
      ctx.lineWidth = item.haloWidth;
      ctx.strokeText(item.text, item.x, item.y);
      ctx.fillStyle = item.textColor;
      ctx.fillText(item.text, item.x, item.y);
      drawn += 1;
    }
    ctx.restore();
    return drawn;
  }
}
export function enqueueLineLabel(
  coords,
  vp,
  name,
  category,
  isSelected,
  theme,
  labelQueue,
) {
  const text = name?.trim();
  if (!text || coords.length < 2) return;
  if (!isSelected && vp.zoom < LABEL_MIN_ZOOM_BY_CATEGORY[category]) return;
  const pts = coords.map((pos) =>
    projectGeoToScreen({ lon: pos[0], lat: pos[1] }, vp),
  );
  const segLengths = [];
  let totalLength = 0;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const len = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    segLengths.push(len);
    totalLength += len;
  }
  if (!isSelected && totalLength < MIN_LINE_LABEL_LENGTH_PX) return;
  let labelX = pts[0].x;
  let labelY = pts[0].y;
  if (totalLength > 0) {
    const targetDist = totalLength * 0.5;
    let acc = 0;
    labelX = pts[pts.length - 1].x;
    labelY = pts[pts.length - 1].y;
    for (let i = 0; i < segLengths.length; i += 1) {
      const segLen = segLengths[i];
      if (acc + segLen >= targetDist && segLen > 0) {
        const t = (targetDist - acc) / segLen;
        const p0 = pts[i];
        const p1 = pts[i + 1];
        labelX = p0.x + (p1.x - p0.x) * t;
        labelY = p0.y + (p1.y - p0.y) * t;
        break;
      }
      acc += segLen;
    }
  }
  const isRoad = category === "road";
  labelQueue.add({
    text,
    x: labelX,
    y: labelY,
    align: "center",
    baseline: "middle",
    priority: isSelected ? LABEL_PRIORITY.selected : LABEL_PRIORITY.road,
    font: `${isSelected ? "bold 11px" : "10px"} ${MAP_FONT_FAMILY}`,
    textColor: theme.onSurfaceColor,
    haloColor: theme.bgSurface,
    haloWidth: 3,
    ...(isRoad ? { dedupeGroup: "road" } : {}),
    ...(isRoad && !isSelected
      ? { minSameTextDistancePx: ROAD_LABEL_MIN_SAME_TEXT_DISTANCE_PX }
      : {}),
  });
}
function isOutsideLabelMargin(x, y, viewportWidthPx, viewportHeightPx) {
  return (
    x < -LABEL_PRE_CULL_MARGIN_PX ||
    x > viewportWidthPx + LABEL_PRE_CULL_MARGIN_PX ||
    y < -LABEL_PRE_CULL_MARGIN_PX ||
    y > viewportHeightPx + LABEL_PRE_CULL_MARGIN_PX
  );
}
function parseFontSizePx(font) {
  const match = /(\d+(?:\.\d+)?)px/.exec(font);
  const parsed = match?.[1] ? Number(match[1]) : 11;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 11;
}
