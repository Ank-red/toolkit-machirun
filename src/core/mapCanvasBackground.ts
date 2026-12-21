/**
 * 地図背景（グリッド／画像／XYZ タイル）およびスケールバー描画モジュール
 *
 * `mapCanvasRenderer.ts` 内部用。回転時は画像・タイル・グリッド層のみ
 * 単一回転変換を適用し、ベクター層との二重回転を防ぐ。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import { computeVisibleXyzTiles, projectGeoToScreen } from "./geo.ts";
import { MAP_FONT_FAMILY } from "./mapCanvasLabels.ts";

// ─── ② 型インポート ─────────────────────────────────────────

import type { GeoBounds, MapBackgroundConfig, MapViewport } from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

const SCALE_BAR_CANDIDATES_M = [50, 100, 200, 500, 1000] as const;
const DEG_TO_RAD = Math.PI / 180;

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** タイル／背景画像の読込キャッシュエントリ */
export interface CanvasImageCacheEntry {
  /** 読込対象の画像要素 */
  readonly image: HTMLImageElement;
  /** 読込状態 */
  status: "loading" | "loaded" | "error";
}

/** テーマ色トークン */
export interface CanvasThemeColors {
  /** 背景サーフェス色 */
  readonly bgSurface: string;
  /** 補助線／グリッド色 */
  readonly outlineColor: string;
  /** 強調プライマリ色 */
  readonly primaryColor: string;
  /** テキストラベル色 */
  readonly onSurfaceColor: string;
}

/** 背景描画の入力パラメータ */
export interface CanvasBackgroundDrawParams {
  /** 2D 描画コンテキスト */
  readonly ctx: CanvasRenderingContext2D;
  /** 現在のビューポート（回転角 `bearingDeg` 含む） */
  readonly viewport: MapViewport;
  /** 背景設定 */
  readonly background: MapBackgroundConfig;
  /** テーマ色 */
  readonly theme: CanvasThemeColors;
  /** 背景画像取得関数 */
  readonly getBackgroundImage: (url: string) => CanvasImageCacheEntry | null;
  /** XYZ タイル画像取得関数 */
  readonly getTileImage: (url: string) => CanvasImageCacheEntry | null;
}

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * ビューポートから正規化済みの回転角（度）を取り出す
 */
export function getBearingDeg(vp: MapViewport): number {
  return vp.bearingDeg !== undefined && Number.isFinite(vp.bearingDeg)
    ? vp.bearingDeg
    : 0;
}

/**
 * 背景層（グリッド／単一画像／XYZ タイル）を単一回転変換下で描画する
 */
export function drawMapBackground(params: CanvasBackgroundDrawParams): void {
  const { ctx, viewport, background, theme } = params;
  if (background.kind === "none") {
    drawFallbackGrid(ctx, viewport, theme.outlineColor);
    return;
  }

  if (background.kind === "image") {
    const entry = params.getBackgroundImage(background.imageUrl);
    withCanvasRotation(ctx, viewport, (unrotatedVp) => {
      const rect = boundsToScreenRect(background.bounds, unrotatedVp);
      if (entry?.status === "loaded" && rect.w > 0 && rect.h > 0) {
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, background.opacity ?? 1));
        ctx.drawImage(entry.image, rect.x, rect.y, rect.w, rect.h);
        ctx.restore();
      } else {
        drawPlaceholderRect(
          ctx,
          rect.x,
          rect.y,
          rect.w,
          rect.h,
          theme.outlineColor,
          theme.onSurfaceColor,
          entry?.status === "error" ? "画像読込失敗" : "背景画像読込中",
        );
      }
    });
    return;
  }

  // タイル選出は回転後 4 隅逆投影で行い、画像配置のみ未回転矩形＋単一回転で二重回転を防ぐ
  const tiles = computeVisibleXyzTiles(viewport, {
    tileUrlTemplate: background.tileUrlTemplate,
    minZoom: background.minZoom,
    maxZoom: background.maxZoom,
    ...(background.bounds ? { bounds: background.bounds } : {}),
    ...(background.tileSize ? { tileSize: background.tileSize } : {}),
    maxTiles: 64,
  });

  const alpha = Math.max(0, Math.min(1, background.opacity ?? 1));
  withCanvasRotation(ctx, viewport, (unrotatedVp) => {
    for (const tile of tiles) {
      const entry = params.getTileImage(tile.url);
      const rect = boundsToScreenRect(tile.bounds, unrotatedVp);
      if (entry?.status === "loaded") {
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.drawImage(entry.image, rect.x, rect.y, rect.w, rect.h);
        ctx.restore();
      } else {
        drawPlaceholderRect(
          ctx,
          rect.x,
          rect.y,
          rect.w,
          rect.h,
          theme.outlineColor,
          theme.onSurfaceColor,
          entry?.status === "error"
            ? `${tile.z}/${tile.x}/${tile.y} (エラー)`
            : `${tile.z}/${tile.x}/${tile.y}`,
        );
      }
    }
  });
}

/**
 * 左下に縮尺スケールバーをスクリーン水平で描画する
 */
export function drawMapScaleBar(
  ctx: CanvasRenderingContext2D,
  vp: MapViewport,
  theme: CanvasThemeColors,
): void {
  if (vp.widthPx < 180 || vp.heightPx < 120) return;
  const tileSize = vp.tileSize ?? 256;
  const cosLat = Math.max(0.05, Math.cos((vp.center.lat * Math.PI) / 180));
  const metersPerPx =
    ((156543.03392 * cosLat) / 2 ** vp.zoom) * (256 / tileSize);
  if (!Number.isFinite(metersPerPx) || metersPerPx <= 0) return;

  let chosenM: number = SCALE_BAR_CANDIDATES_M[0];
  let barWidthPx = chosenM / metersPerPx;
  for (const candidate of SCALE_BAR_CANDIDATES_M) {
    const px = candidate / metersPerPx;
    if (px <= 150) {
      chosenM = candidate;
      barWidthPx = px;
    }
  }
  if (barWidthPx < 24) return;

  const x = 16;
  const y = vp.heightPx - 16;
  const label = chosenM >= 1000 ? `${chosenM / 1000} km` : `${chosenM} m`;

  ctx.save();
  ctx.lineCap = "square";
  const trace = (): void => {
    ctx.beginPath();
    ctx.moveTo(x, y - 6);
    ctx.lineTo(x, y);
    ctx.lineTo(x + barWidthPx, y);
    ctx.lineTo(x + barWidthPx, y - 6);
    ctx.stroke();
  };
  ctx.strokeStyle = theme.bgSurface;
  ctx.lineWidth = 4;
  trace();
  ctx.strokeStyle = theme.onSurfaceColor;
  ctx.lineWidth = 1.5;
  trace();

  ctx.font = `11px ${MAP_FONT_FAMILY}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "bottom";
  ctx.lineJoin = "round";
  ctx.lineWidth = 3;
  ctx.strokeStyle = theme.bgSurface;
  ctx.strokeText(label, x, y - 5);
  ctx.fillStyle = theme.onSurfaceColor;
  ctx.fillText(label, x, y - 5);
  ctx.restore();
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function withCanvasRotation(
  ctx: CanvasRenderingContext2D,
  vp: MapViewport,
  drawFn: (unrotatedVp: MapViewport) => void,
): void {
  const bearing = getBearingDeg(vp);
  if (bearing === 0) {
    drawFn(vp);
    return;
  }
  const cx = vp.widthPx * 0.5;
  const cy = vp.heightPx * 0.5;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-bearing * DEG_TO_RAD);
  ctx.translate(-cx, -cy);
  drawFn({ ...vp, bearingDeg: 0 });
  ctx.restore();
}

function drawFallbackGrid(
  ctx: CanvasRenderingContext2D,
  vp: MapViewport,
  outlineColor: string,
): void {
  const frac = vp.zoom - Math.floor(vp.zoom);
  const majorStep = Math.round(64 + frac * 64);
  const minorStep = majorStep * 0.5;
  const cx = vp.widthPx * 0.5;
  const cy = vp.heightPx * 0.5;
  const halfSpan = Math.hypot(vp.widthPx, vp.heightPx) * 0.5 + majorStep;

  withCanvasRotation(ctx, vp, () => {
    const startX = cx - Math.ceil(halfSpan / minorStep) * minorStep;
    const endX = cx + halfSpan;
    const startY = cy - Math.ceil(halfSpan / minorStep) * minorStep;
    const endY = cy + halfSpan;

    ctx.save();
    ctx.strokeStyle = outlineColor;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.08;
    ctx.beginPath();
    for (let x = startX; x <= endX; x += minorStep) {
      ctx.moveTo(x, startY);
      ctx.lineTo(x, endY);
    }
    for (let y = startY; y <= endY; y += minorStep) {
      ctx.moveTo(startX, y);
      ctx.lineTo(endX, y);
    }
    ctx.stroke();

    const startMajX = cx - Math.ceil(halfSpan / majorStep) * majorStep;
    const startMajY = cy - Math.ceil(halfSpan / majorStep) * majorStep;
    ctx.globalAlpha = 0.16;
    ctx.beginPath();
    for (let x = startMajX; x <= endX; x += majorStep) {
      ctx.moveTo(x, startY);
      ctx.lineTo(x, endY);
    }
    for (let y = startMajY; y <= endY; y += majorStep) {
      ctx.moveTo(startX, y);
      ctx.lineTo(endX, y);
    }
    ctx.stroke();
    ctx.restore();
  });
}

function drawPlaceholderRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  outlineColor: string,
  labelColor: string,
  label: string,
): void {
  if (w <= 2 || h <= 2) return;
  ctx.save();
  ctx.strokeStyle = outlineColor;
  ctx.globalAlpha = 0.45;
  ctx.setLineDash([4, 4]);
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, w, h);
  ctx.setLineDash([]);
  if (w >= 64 && h >= 28) {
    ctx.fillStyle = labelColor;
    ctx.globalAlpha = 0.55;
    ctx.font = `11px ${MAP_FONT_FAMILY}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, x + w * 0.5, y + h * 0.5);
  }
  ctx.restore();
}

function boundsToScreenRect(
  bounds: GeoBounds,
  vp: MapViewport,
): { x: number; y: number; w: number; h: number } {
  const nw = projectGeoToScreen({ lon: bounds.minLon, lat: bounds.maxLat }, vp);
  const se = projectGeoToScreen({ lon: bounds.maxLon, lat: bounds.minLat }, vp);
  return { x: nw.x, y: nw.y, w: se.x - nw.x, h: se.y - nw.y };
}
