/**
 * 地図オーバーレイ（マルチモーダル経路・検索ハイライト・現在地マーカー）描画モジュール
 *
 * `mapCanvasRenderer.ts` 内部用。すべての位置投影は `projectGeoToScreen` に一本化し、 現在地の方位矢印のみ
 * `yawDeg - bearingDeg` で画面回転と整合させる。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import { projectGeoToScreen, worldToGeo } from "./geo.ts";
import { getBearingDeg } from "./mapCanvasBackground.ts";
import type { CanvasThemeColors } from "./mapCanvasBackground.ts";
// ─── ② 型インポート ─────────────────────────────────────────
import { LABEL_PRIORITY, MAP_FONT_FAMILY } from "./mapCanvasLabels.ts";
import type { CanvasLabelQueue } from "./mapCanvasLabels.ts";
import type {
  GeoPoint,
  MapSearchResult,
  MapViewport,
  PositionSample,
  PositionSnapshot,
  RouteLeg,
  RoutePlan,
  WorldCoordinateTransform,
  WorldPoint,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

const DEG_TO_RAD = Math.PI / 180;

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/** 検索ハイライトピンを親レイヤー非表示時でも前面へ描画する */
/** `drawHighlightedFeaturesOverlay` の描画パラメータ */
export interface HighlightedFeaturesOverlayParams {
  readonly ctx: CanvasRenderingContext2D;
  readonly vp: MapViewport;
  readonly highlighted: readonly MapSearchResult[] | undefined;
  readonly theme: CanvasThemeColors;
  readonly labelQueue: CanvasLabelQueue;
}

/** 検索ハイライトピンを親レイヤー非表示時でも前面へ描画する */
export function drawHighlightedFeaturesOverlay(
  params: HighlightedFeaturesOverlayParams,
): void {
  const { ctx, vp, highlighted, theme, labelQueue } = params;
  if (!highlighted || highlighted.length === 0) return;
  for (const item of highlighted) {
    const pt = projectGeoToScreen(
      { lon: item.center[0], lat: item.center[1] },
      vp,
    );
    ctx.save();
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 13, 0, Math.PI * 2);
    ctx.fillStyle = theme.primaryColor;
    ctx.globalAlpha = 0.22;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 7.5, 0, Math.PI * 2);
    ctx.fillStyle = theme.primaryColor;
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
    ctx.restore();

    const label =
      typeof item.feature.properties.name === "string"
        ? item.feature.properties.name
        : item.layerName;
    if (label) {
      labelQueue.add({
        text: label,
        x: pt.x + 12,
        y: pt.y,
        align: "left",
        baseline: "middle",
        priority: LABEL_PRIORITY.highlight,
        font: `bold 12px ${MAP_FONT_FAMILY}`,
        textColor: theme.onSurfaceColor,
        haloColor: theme.bgSurface,
        haloWidth: 4,
      });
    }
  }
}

/** 経路計画（マルチモーダル区間または単一線）を描画する */
/** `drawRouteOverlay` の描画パラメータ */
export interface RouteOverlayParams {
  readonly ctx: CanvasRenderingContext2D;
  readonly vp: MapViewport;
  readonly routePlan: RoutePlan | null;
  readonly transform: WorldCoordinateTransform | undefined;
  readonly theme: CanvasThemeColors;
  readonly labelQueue: CanvasLabelQueue;
}

/** 経路計画（マルチモーダル区間または単一線）を描画する */
export function drawRouteOverlay(params: RouteOverlayParams): void {
  const { ctx, vp, routePlan, transform, theme, labelQueue } = params;
  if (!routePlan || routePlan.points.length < 2) return;

  if (routePlan.legs && routePlan.legs.length > 0) {
    for (const leg of routePlan.legs) {
      drawRouteLeg({ ctx, vp, leg, transform, theme, labelQueue });
    }
  } else {
    ctx.save();
    traceWorldPolyline(ctx, routePlan.points, vp, transform);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 8;
    ctx.stroke();
    ctx.strokeStyle = theme.primaryColor;
    ctx.lineWidth = 4.5;
    ctx.stroke();
    ctx.restore();
  }

  const startPt = projectGeoToScreen(
    resolveWorldPointToGeo(routePlan.points[0]!, transform),
    vp,
  );
  const endPt = projectGeoToScreen(
    resolveWorldPointToGeo(
      routePlan.points[routePlan.points.length - 1]!,
      transform,
    ),
    vp,
  );
  ctx.save();
  drawMarkerDot(ctx, startPt.x, startPt.y, "#2e7d32");
  drawMarkerDot(ctx, endPt.x, endPt.y, "#c62828");
  ctx.restore();
}

/** 現在地ドットと回転整合済みの方位矢印を描画する */
/** `drawCurrentPositionOverlay` の描画パラメータ */
export interface CurrentPositionOverlayParams {
  readonly ctx: CanvasRenderingContext2D;
  readonly vp: MapViewport;
  readonly position: PositionSample | PositionSnapshot | null;
  readonly transform: WorldCoordinateTransform | undefined;
  readonly primaryColor: string;
}

/** 現在地ドットと回転整合済みの方位矢印を描画する */
export function drawCurrentPositionOverlay(
  params: CurrentPositionOverlayParams,
): void {
  const { ctx, vp, position, transform, primaryColor } = params;
  if (!position) return;
  const pt = projectGeoToScreen(
    resolveWorldPointToGeo(
      { x: position.x, y: position.y, z: position.z },
      transform,
    ),
    vp,
  );
  ctx.save();
  ctx.translate(pt.x, pt.y);
  ctx.beginPath();
  ctx.arc(0, 0, 14, 0, Math.PI * 2);
  ctx.fillStyle = primaryColor;
  ctx.globalAlpha = 0.22;
  ctx.fill();
  ctx.globalAlpha = 1;
  if (position.yawDeg !== undefined && Number.isFinite(position.yawDeg)) {
    const relativeDeg = position.yawDeg - getBearingDeg(vp);
    ctx.save();
    ctx.rotate(relativeDeg * DEG_TO_RAD);
    ctx.beginPath();
    ctx.moveTo(0, -16);
    ctx.lineTo(6, -5);
    ctx.lineTo(-6, -5);
    ctx.closePath();
    ctx.fillStyle = primaryColor;
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();
  }
  drawMarkerDot(ctx, 0, 0, primaryColor);
  ctx.restore();
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function resolveWorldPointToGeo(
  point: WorldPoint,
  transform?: WorldCoordinateTransform,
): GeoPoint {
  return transform
    ? worldToGeo(point, transform)
    : { lon: point.x, lat: point.z, alt: point.y };
}

interface RouteLegDrawParams {
  readonly ctx: CanvasRenderingContext2D;
  readonly vp: MapViewport;
  readonly leg: RouteLeg;
  readonly transform: WorldCoordinateTransform | undefined;
  readonly theme: CanvasThemeColors;
  readonly labelQueue: CanvasLabelQueue;
}

function drawRouteLeg(params: RouteLegDrawParams): void {
  const { ctx, vp, leg, transform, theme, labelQueue } = params;
  if (leg.points.length < 2) return;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  traceWorldPolyline(ctx, leg.points, vp, transform);

  if (leg.mode === "walking") {
    ctx.setLineDash([2, 7]);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 6.5;
    ctx.stroke();
    ctx.strokeStyle = theme.primaryColor;
    ctx.lineWidth = 3.5;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
    return;
  }

  const color =
    leg.mode === "transit" ? (leg.color ?? "#1565c0") : theme.primaryColor;
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = leg.mode === "transit" ? 9 : 8;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = leg.mode === "transit" ? 5.5 : 4.5;
  ctx.stroke();

  if (leg.mode === "transit") {
    const dep = projectGeoToScreen(
      resolveWorldPointToGeo(leg.points[0]!, transform),
      vp,
    );
    const arr = projectGeoToScreen(
      resolveWorldPointToGeo(leg.points[leg.points.length - 1]!, transform),
      vp,
    );
    drawStopRing(ctx, dep.x, dep.y, color);
    drawStopRing(ctx, arr.x, arr.y, color);
    enqueueStopLabel({
      labelQueue,
      stopName: leg.departureStopName,
      x: dep.x,
      y: dep.y,
      theme,
    });
    enqueueStopLabel({
      labelQueue,
      stopName: leg.arrivalStopName,
      x: arr.x,
      y: arr.y,
      theme,
    });
  }
  ctx.restore();
}

interface StopLabelParams {
  readonly labelQueue: CanvasLabelQueue;
  readonly stopName: string | undefined;
  readonly x: number;
  readonly y: number;
  readonly theme: CanvasThemeColors;
}

function enqueueStopLabel(params: StopLabelParams): void {
  const { labelQueue, stopName, x, y, theme } = params;
  if (!stopName) return;
  labelQueue.add({
    text: stopName,
    x: x + 9,
    y,
    align: "left",
    baseline: "middle",
    priority: LABEL_PRIORITY.route,
    font: `bold 11px ${MAP_FONT_FAMILY}`,
    textColor: theme.onSurfaceColor,
    haloColor: theme.bgSurface,
    haloWidth: 3.5,
  });
}

function traceWorldPolyline(
  ctx: CanvasRenderingContext2D,
  points: readonly WorldPoint[],
  vp: MapViewport,
  transform?: WorldCoordinateTransform,
): void {
  ctx.beginPath();
  points.forEach((wp, idx) => {
    const pt = projectGeoToScreen(resolveWorldPointToGeo(wp, transform), vp);
    if (idx === 0) ctx.moveTo(pt.x, pt.y);
    else ctx.lineTo(pt.x, pt.y);
  });
}

function drawMarkerDot(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  fill: string,
): void {
  ctx.beginPath();
  ctx.arc(x, y, 6, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 2;
  ctx.stroke();
}

function drawStopRing(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  color: string,
): void {
  ctx.beginPath();
  ctx.arc(x, y, 5.5, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = color;
  ctx.stroke();
}
