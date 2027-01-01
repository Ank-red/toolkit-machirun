/**
 * 地図背景（グリッド／画像／XYZ タイル）およびスケールバー描画モジュール
 *
 * `mapCanvasRenderer.ts` 内部用。回転時は画像・タイル・グリッド層のみ 単一回転変換を適用し、ベクター層との二重回転を防ぐ。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import {
  computeViewportMetersPerPixel,
  computeVisibleXyzTiles,
  expandTileUrlTemplate,
  projectGeoToScreen,
} from "./geo.ts";
import type { TileCoord } from "./geo.ts";
// ─── ② 型インポート ─────────────────────────────────────────
import { MAP_FONT_FAMILY } from "./mapCanvasLabels.ts";
import type { GeoBounds, MapBackgroundConfig, MapViewport } from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

const SCALE_BAR_CANDIDATES_M = [50, 100, 200, 500, 1000] as const;
const DEG_TO_RAD = Math.PI / 180;
const MAX_IMAGE_LATITUDE_STRIPS = 32;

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

const DEFAULT_CANVAS_THEME_FALLBACK: CanvasThemeColors = {
  bgSurface: "#1d1b20",
  outlineColor: "#49454f",
  primaryColor: "#6750a4",
  onSurfaceColor: "#e6e1e5",
};

function splitTopLevelLightDarkArgs(inner: string): [string, string] | null {
  let depth = 0;
  let commaIdx = -1;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      if (depth === 0) return null;
      depth -= 1;
    } else if (ch === "," && depth === 0) {
      if (commaIdx !== -1) return null;
      commaIdx = i;
    }
  }
  if (depth !== 0 || commaIdx === -1) return null;
  const lightPart = inner.slice(0, commaIdx).trim();
  const darkPart = inner.slice(commaIdx + 1).trim();
  return lightPart && darkPart ? [lightPart, darkPart] : null;
}

/**
 * CSS カスタムプロパティや計算スタイルから取得した色文字列を HTML5 2D Canvas 互換の実色へ解決する
 *
 * `aquarim` 等の `light-dark(<light>, <dark>)` トークン文字列が未評価のまま渡された場合は `preferDark`
 * に応じた側の色を展開し、未解決 `var(...)` や透明初期値は `fallback` へ安全に倒す。
 */
export function resolveCanvasCssColor(
  rawColor: string | undefined,
  fallback: string,
  preferDark: boolean = true,
): string {
  const trimmed = rawColor?.trim() ?? "";
  if (
    !trimmed ||
    trimmed === "transparent" ||
    trimmed === "rgba(0, 0, 0, 0)" ||
    trimmed === "rgba(0,0,0,0)"
  ) {
    return fallback;
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("light-dark(") && trimmed.endsWith(")")) {
    const inner = trimmed.slice("light-dark(".length, -1);
    const pair = splitTopLevelLightDarkArgs(inner);
    if (!pair) return fallback;
    return resolveCanvasCssColor(
      preferDark ? pair[1] : pair[0],
      fallback,
      preferDark,
    );
  }
  if (lower.includes("var(") || lower.includes("light-dark(")) {
    return fallback;
  }
  return trimmed;
}

/** `CanvasThemeColors` 全体を Canvas 2D 描画可能な色文字列へ正規化する */
export function resolveCanvasThemeColors(
  input: Partial<CanvasThemeColors>,
  fallback: CanvasThemeColors = DEFAULT_CANVAS_THEME_FALLBACK,
  preferDark: boolean = true,
): CanvasThemeColors {
  return {
    bgSurface: resolveCanvasCssColor(
      input.bgSurface,
      fallback.bgSurface,
      preferDark,
    ),
    outlineColor: resolveCanvasCssColor(
      input.outlineColor,
      fallback.outlineColor,
      preferDark,
    ),
    primaryColor: resolveCanvasCssColor(
      input.primaryColor,
      fallback.primaryColor,
      preferDark,
    ),
    onSurfaceColor: resolveCanvasCssColor(
      input.onSurfaceColor,
      fallback.onSurfaceColor,
      preferDark,
    ),
  };
}

/** Overzoom 切り抜き元矩形（画像ピクセル座標） */
export interface OverzoomTileCropRect {
  /** 元画像上の切り抜き開始 X（px） */
  readonly sx: number;
  /** 元画像上の切り抜き開始 Y（px） */
  readonly sy: number;
  /** 元画像上の切り抜き幅（px） */
  readonly sw: number;
  /** 元画像上の切り抜き高さ（px） */
  readonly sh: number;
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
  /** 新規通信を起こさずキャッシュ済みタイルのみ確認する関数（省略可） */
  readonly peekTileImage?: (url: string) => CanvasImageCacheEntry | null;
}

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * 対象タイル座標を包含する指定ズームの親タイル座標を算出する
 *
 * @param tile 対象の子タイル座標
 * @param parentZoom 取得したい親ズームレベル（`0 <= parentZoom <= tile.z`）
 * @returns 親タイル座標（範囲外の場合は `null`）
 */
export function getParentTileCoord(
  tile: TileCoord,
  parentZoom: number,
): TileCoord | null {
  const safeParentZ = Math.floor(parentZoom);
  if (
    !Number.isFinite(safeParentZ) ||
    safeParentZ < 0 ||
    safeParentZ > tile.z
  ) {
    return null;
  }
  if (safeParentZ === tile.z) {
    return { z: tile.z, x: tile.x, y: tile.y };
  }
  const scale = 2 ** (tile.z - safeParentZ);
  return {
    z: safeParentZ,
    x: Math.floor(tile.x / scale),
    y: Math.floor(tile.y / scale),
  };
}

/**
 * 親タイル画像から子タイル領域を切り抜くための元画像矩形（`sx, sy, sw, sh`）を算出する
 *
 * @param target 描画先の子タイル座標
 * @param parent 描画元に使う親タイル座標（`parent.z <= target.z`）
 * @param sourceWidthPx 親タイル元画像の幅（px、正の有限値）
 * @param sourceHeightPx 親タイル元画像の高さ（px、既定 `sourceWidthPx`）
 * @returns `drawImage` へそのまま渡せる切り抜き矩形（親子不整合・不正寸法時は `null`）
 */
export function computeOverzoomTileCrop(
  target: TileCoord,
  parent: TileCoord,
  sourceWidthPx: number,
  sourceHeightPx: number = sourceWidthPx,
): OverzoomTileCropRect | null {
  if (
    parent.z > target.z ||
    parent.z < 0 ||
    !Number.isFinite(sourceWidthPx) ||
    !Number.isFinite(sourceHeightPx) ||
    sourceWidthPx <= 0 ||
    sourceHeightPx <= 0
  ) {
    return null;
  }
  const scale = 2 ** (target.z - parent.z);
  const expectedParentX = Math.floor(target.x / scale);
  const expectedParentY = Math.floor(target.y / scale);
  if (expectedParentX !== parent.x || expectedParentY !== parent.y) {
    return null;
  }
  const offsetX = target.x - parent.x * scale;
  const offsetY = target.y - parent.y * scale;
  const sw = sourceWidthPx / scale;
  const sh = sourceHeightPx / scale;
  return {
    sx: offsetX * sw,
    sy: offsetY * sh,
    sw,
    sh,
  };
}

/** ビューポートから正規化済みの回転角（度）を取り出す */
export function getBearingDeg(vp: MapViewport): number {
  return vp.bearingDeg !== undefined && Number.isFinite(vp.bearingDeg)
    ? vp.bearingDeg
    : 0;
}

/** 背景層（グリッド／単一画像／XYZ タイル）を単一回転変換下で描画する */
export function drawMapBackground(params: CanvasBackgroundDrawParams): void {
  const { ctx, viewport, background, theme } = params;
  if (background.kind === "none") {
    drawFallbackGrid(ctx, viewport, theme.outlineColor);
    return;
  }

  if (background.kind === "image") {
    const entry = params.getBackgroundImage(background.imageUrl);
    const isRotated = getBearingDeg(viewport) !== 0;
    withCanvasRotation(ctx, viewport, (unrotatedVp) => {
      const rect = boundsToScreenRect(background.bounds, unrotatedVp);
      if (entry?.status === "loaded" && rect.w > 0 && rect.h > 0) {
        const drawn = drawMercatorImageStrips({
          ctx,
          image: entry.image,
          bounds: background.bounds,
          rect,
          unrotatedVp,
          alpha: Math.max(0, Math.min(1, background.opacity ?? 1)),
          isRotated,
        });
        if (drawn) return;
      }
      drawPlaceholderRect({
        ctx,
        rect,
        outlineColor: theme.outlineColor,
        labelColor: theme.onSurfaceColor,
        label: entry?.status === "error" ? "画像読込失敗" : "背景画像読込中",
      });
    });
    return;
  }

  // タイル選出は回転後 4 隅逆投影で行い、画像配置のみ未回転矩形＋単一回転で二重回転を防ぐ
  const safeMinZoom = Math.max(0, Math.min(22, Math.floor(background.minZoom)));
  const safeMaxZoom = Math.max(
    safeMinZoom,
    Math.min(22, Math.floor(background.maxZoom)),
  );
  const nativeMaxZoom =
    background.maxNativeZoom !== undefined &&
    Number.isFinite(background.maxNativeZoom)
      ? Math.max(
          safeMinZoom,
          Math.min(safeMaxZoom, Math.floor(background.maxNativeZoom)),
        )
      : safeMaxZoom;
  const tileSize = background.tileSize ?? 256;

  const tiles = computeVisibleXyzTiles(viewport, {
    tileUrlTemplate: background.tileUrlTemplate,
    minZoom: safeMinZoom,
    maxZoom: safeMaxZoom,
    ...(background.bounds ? { bounds: background.bounds } : {}),
    ...(background.tileSize ? { tileSize: background.tileSize } : {}),
    maxTiles: 64,
  });

  const alpha = Math.max(0, Math.min(1, background.opacity ?? 1));
  withCanvasRotation(ctx, viewport, (unrotatedVp) => {
    for (const tile of tiles) {
      const rect = boundsToScreenRect(tile.bounds, unrotatedVp);
      if (rect.w <= 0 || rect.h <= 0) continue;

      const requestedCoord: TileCoord =
        tile.z > nativeMaxZoom
          ? (getParentTileCoord(tile, nativeMaxZoom) ?? tile)
          : tile;
      const requestedUrl =
        requestedCoord.z === tile.z
          ? tile.url
          : expandTileUrlTemplate(
              background.tileUrlTemplate,
              requestedCoord.z,
              requestedCoord.x,
              requestedCoord.y,
            );
      const entry = params.getTileImage(requestedUrl);

      if (entry?.status === "loaded") {
        drawTileWithCrop({
          ctx,
          image: entry.image,
          targetCoord: tile,
          sourceCoord: requestedCoord,
          fallbackTileSize: tileSize,
          rect,
          alpha,
        });
        continue;
      }

      // 対象（または maxNativeZoom 親）が未読込・エラー時はキャッシュ済みの祖先タイルを拡大描画する
      const fallback = params.peekTileImage
        ? findLoadedAncestorTile({
            target: tile,
            startZoom: requestedCoord.z - 1,
            minZoom: safeMinZoom,
            tileUrlTemplate: background.tileUrlTemplate,
            peekTileImage: params.peekTileImage,
          })
        : null;
      if (fallback) {
        drawTileWithCrop({
          ctx,
          image: fallback.entry.image,
          targetCoord: tile,
          sourceCoord: fallback.coord,
          fallbackTileSize: tileSize,
          rect,
          alpha,
        });
        continue;
      }

      drawPlaceholderRect({
        ctx,
        rect,
        outlineColor: theme.outlineColor,
        labelColor: theme.onSurfaceColor,
        label:
          entry?.status === "error"
            ? `${requestedCoord.z}/${requestedCoord.x}/${requestedCoord.y} (エラー)`
            : `${requestedCoord.z}/${requestedCoord.x}/${requestedCoord.y}`,
      });
    }
  });
}

/** 左下に縮尺スケールバーをスクリーン水平で描画する */
export function drawMapScaleBar(
  ctx: CanvasRenderingContext2D,
  vp: MapViewport,
  theme: CanvasThemeColors,
): void {
  if (vp.widthPx < 180 || vp.heightPx < 120) return;
  const metersPerPx = computeViewportMetersPerPixel(vp);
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

interface PlaceholderRectParams {
  readonly ctx: CanvasRenderingContext2D;
  readonly rect: { x: number; y: number; w: number; h: number };
  readonly outlineColor: string;
  readonly labelColor: string;
  readonly label: string;
}

function drawPlaceholderRect(params: PlaceholderRectParams): void {
  const { ctx, rect, outlineColor, labelColor, label } = params;
  const { x, y, w, h } = rect;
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

function getImageDimension(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : 0;
}

/**
 * 等緯度間隔の単一背景画像を Web Mercator 緯度非線形性に合わせて水平ストリップ分割描画する
 *
 * @returns 有効画像寸法として処理した場合 `true`（サイズ 0 等で未描画時は `false`）
 */
interface MercatorImageStripsParams {
  readonly ctx: CanvasRenderingContext2D;
  readonly image: HTMLImageElement;
  readonly bounds: GeoBounds;
  readonly rect: { x: number; y: number; w: number; h: number };
  readonly unrotatedVp: MapViewport;
  readonly alpha: number;
  readonly isRotated: boolean;
}

function drawMercatorImageStrips(params: MercatorImageStripsParams): boolean {
  const { ctx, image, bounds, rect, unrotatedVp, alpha, isRotated } = params;
  const imgW =
    getImageDimension(image.naturalWidth) || getImageDimension(image.width);
  const imgH =
    getImageDimension(image.naturalHeight) || getImageDimension(image.height);
  const latSpanDeg = bounds.maxLat - bounds.minLat;
  if (imgW <= 0 || imgH <= 0 || latSpanDeg <= 0) {
    return false;
  }

  const stripCount = Math.max(
    1,
    Math.min(
      MAX_IMAGE_LATITUDE_STRIPS,
      Math.floor(imgH),
      Math.ceil(latSpanDeg * 200 - 1e-9),
    ),
  );
  const lonCenter = (bounds.minLon + bounds.maxLon) * 0.5;
  const halfDiag = isRotated
    ? Math.hypot(unrotatedVp.widthPx, unrotatedVp.heightPx) * 0.5
    : 0;
  const minVisY = isRotated ? unrotatedVp.heightPx * 0.5 - halfDiag : 0;
  const maxVisY = isRotated
    ? unrotatedVp.heightPx * 0.5 + halfDiag
    : unrotatedVp.heightPx;

  let prevDy = projectGeoToScreen(
    { lon: lonCenter, lat: bounds.maxLat },
    unrotatedVp,
  ).y;

  ctx.save();
  ctx.globalAlpha = alpha;
  for (let i = 0; i < stripCount; i += 1) {
    const sy = (imgH * i) / stripCount;
    const syNext = (imgH * (i + 1)) / stripCount;
    const sh = syNext - sy;
    const latBottom = bounds.maxLat - latSpanDeg * (syNext / imgH);
    const dyTop = prevDy;
    const dyBottom = projectGeoToScreen(
      { lon: lonCenter, lat: latBottom },
      unrotatedVp,
    ).y;
    prevDy = dyBottom;
    const dh = dyBottom - dyTop;
    if (sh <= 0 || dh <= 0) continue;
    if (dyBottom < minVisY || dyTop > maxVisY) continue;
    // 隣接ストリップ境界のサブピクセル隙間（1px 横筋）を重なり補正で解消する
    const drawH = i < stripCount - 1 ? dh + 0.65 : dh;
    ctx.drawImage(image, 0, sy, imgW, sh, rect.x, dyTop, rect.w, drawH);
  }
  ctx.restore();
  return true;
}

interface TileCropDrawParams {
  readonly ctx: CanvasRenderingContext2D;
  readonly image: HTMLImageElement;
  readonly targetCoord: TileCoord;
  readonly sourceCoord: TileCoord;
  readonly fallbackTileSize: number;
  readonly rect: { x: number; y: number; w: number; h: number };
  readonly alpha: number;
}

function resolvePositiveDimension(
  primary: number,
  secondary: number,
  fallback: number,
): number {
  if (primary > 0) return primary;
  if (secondary > 0) return secondary;
  return fallback;
}

function drawTileWithCrop(params: TileCropDrawParams): void {
  const {
    ctx,
    image,
    targetCoord,
    sourceCoord,
    fallbackTileSize,
    rect,
    alpha,
  } = params;
  ctx.save();
  ctx.globalAlpha = alpha;
  if (sourceCoord.z < targetCoord.z) {
    const imgW = resolvePositiveDimension(
      image.naturalWidth,
      image.width,
      fallbackTileSize,
    );
    const imgH = resolvePositiveDimension(
      image.naturalHeight,
      image.height,
      fallbackTileSize,
    );
    const crop = computeOverzoomTileCrop(targetCoord, sourceCoord, imgW, imgH);
    if (crop) {
      ctx.drawImage(
        image,
        crop.sx,
        crop.sy,
        crop.sw,
        crop.sh,
        rect.x,
        rect.y,
        rect.w,
        rect.h,
      );
      ctx.restore();
      return;
    }
  }
  ctx.drawImage(image, rect.x, rect.y, rect.w, rect.h);
  ctx.restore();
}

interface AncestorTileLookupParams {
  readonly target: TileCoord;
  readonly startZoom: number;
  readonly minZoom: number;
  readonly tileUrlTemplate: string;
  readonly peekTileImage: (url: string) => CanvasImageCacheEntry | null;
}

function findLoadedAncestorTile(
  params: AncestorTileLookupParams,
): { coord: TileCoord; entry: CanvasImageCacheEntry } | null {
  const { target, startZoom, minZoom, tileUrlTemplate, peekTileImage } = params;
  for (let z = startZoom; z >= minZoom; z -= 1) {
    const coord = getParentTileCoord(target, z);
    if (!coord) continue;
    const url = expandTileUrlTemplate(
      tileUrlTemplate,
      coord.z,
      coord.x,
      coord.y,
    );
    const entry = peekTileImage(url);
    if (entry?.status === "loaded") {
      return { coord, entry };
    }
  }
  return null;
}
