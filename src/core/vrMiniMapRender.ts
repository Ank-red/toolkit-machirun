/**
 * VR ミニマップ用レイヤー絞り込み・オフスクリーン Canvas 描画モジュール
 *
 * サイズ別キャッシュ付きオフスクリーン Canvas を再利用し、PNG DataURL /
 * 純粋 Base64 文字列 / Raw RGBA ピクセル配列（`toDataURL` 非経由）を出力する。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import { renderMapCanvasFrame } from "./mapCanvasRenderer.ts";

// ─── ② 型インポート ─────────────────────────────────────────

import type {
  CanvasImageCacheEntry,
  CanvasThemeColors,
} from "./mapCanvasBackground.ts";
import type { MapCanvasRenderParams } from "./mapCanvasRenderer.ts";
import type {
  MapBackgroundConfig,
  MapFeature,
  MapLayerSource,
  MapSearchResult,
  MapViewport,
  PositionSample,
  PositionSnapshot,
  RoutePlan,
  WorldCoordinateTransform,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** VR ミニマップ既定の高コントラストダークテーマ */
export const DEFAULT_VR_MINIMAP_THEME: CanvasThemeColors = Object.freeze({
  bgSurface: "#0b1220",
  outlineColor: "#334155",
  primaryColor: "#38bdf8",
  onSurfaceColor: "#f8fafc",
});

/** 現在地の縦方向画面比率（上から 70%） */
export const SELF_POSITION_SCREEN_Y_RATIO = 0.7;

/** Web Mercator ズーム 0・赤道上の 1px あたりメートル数 */
export const METERS_PER_PX_Z0 = 156_543.03392;

/** 既定タイルサイズ（px） */
export const MINIMAP_DEFAULT_TILE_SIZE = 256;

const PNG_DATA_URL_PREFIX = "data:image/png;base64,";
const MAX_CACHED_CANVASES = 8;
const DEG_TO_RAD = Math.PI / 180;

/** サイズキー（`WxH`）ごとのオフスクリーン Canvas 再利用キャッシュ */
const miniMapCanvasCache = new Map<string, HTMLCanvasElement>();

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** `renderNavigationMiniMapDataUrl` / `renderNavigationMiniMapPngBase64` / `renderNavigationMiniMapRgba` の入力オプション */
export interface RenderNavigationMiniMapOptions {
  /** 描画に使用するビューポート */
  readonly viewport: MapViewport;
  /** 表示対象のレイヤー群（内部で道路・建物レイヤーへ絞り込まれる） */
  readonly layers: readonly MapLayerSource[];
  /** 背景描画設定（既定 `{ kind: "none" }`） */
  readonly background?: MapBackgroundConfig;
  /** テーマ色（既定 `DEFAULT_VR_MINIMAP_THEME`） */
  readonly theme?: CanvasThemeColors;
  /** 選択中の地物（既定 `null`） */
  readonly selectedFeature?: MapFeature | null;
  /** ハイライト表示する検索結果一覧（省略可） */
  readonly highlightedFeatures?: readonly MapSearchResult[];
  /** 描画する経路計画（既定 `null`） */
  readonly routePlan?: RoutePlan | null;
  /** 現在地サンプル／スナップショット（既定 `null`） */
  readonly position?: PositionSample | PositionSnapshot | null;
  /** ワールド⇔地理座標変換パラメータ（省略可） */
  readonly coordinateTransform?: WorldCoordinateTransform;
  /** 背景画像取得コールバック（省略時は常に `null`） */
  readonly getBackgroundImage?: (url: string) => CanvasImageCacheEntry | null;
  /** XYZ タイル画像取得コールバック（省略時は常に `null`） */
  readonly getTileImage?: (url: string) => CanvasImageCacheEntry | null;
}

/** `renderNavigationMiniMapRgba` の描画結果 */
export interface NavigationMiniMapRgbaResult {
  /** 描画幅（px、正の整数） */
  readonly width: number;
  /** 描画高さ（px、正の整数） */
  readonly height: number;
  /** RGBA8888 生ピクセル配列（長さ `width * height * 4`、独立コピー） */
  readonly rgba: Uint8Array;
  /** 描画に使用したズームレベル */
  readonly zoom: number;
  /** 描画ビューポートの前方可視距離（メートル） */
  readonly aheadDistanceM: number;
}

interface RenderedMiniMapSurface {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly width: number;
  readonly height: number;
  readonly tileSize: number;
}

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * VR ミニマップ描画向けにレイヤーを建物・広場・道路・鉄道のみへ絞り込む
 *
 * 店舗・停留所等の高密度 POI レイヤーを除外して描画負荷を抑える。
 *
 * @param layers 入力レイヤー一覧
 * @returns `category` が `"building"` / `"plaza"` / `"road"` / `"railway"` のレイヤーのみを含む新配列
 */
export function filterMiniMapLayers(
  layers: readonly MapLayerSource[],
): MapLayerSource[] {
  return layers.filter(
    (layer) =>
      layer.entry.category === "building" ||
      layer.entry.category === "plaza" ||
      layer.entry.category === "road" ||
      layer.entry.category === "railway",
  );
}

/**
 * オフスクリーン Canvas へ VR 向け高コントラストミニマップを描画し PNG DataURL を返す
 *
 * Canvas 要素はサイズ単位でキャッシュ再利用する。DOM 非存在環境や描画不能時は `null` を返す。
 *
 * @param options ビューポート・レイヤー・経路・現在地・背景設定
 * @returns PNG DataURL（DOM 非存在時・描画不能時は `null`）
 */
export function renderNavigationMiniMapDataUrl(
  options: RenderNavigationMiniMapOptions,
): string | null {
  const surface = renderMiniMapToSurface(options);
  if (!surface) return null;

  try {
    const dataUrl = surface.canvas.toDataURL("image/png");
    return dataUrl.startsWith(PNG_DATA_URL_PREFIX) ? dataUrl : null;
  } catch {
    miniMapCanvasCache.delete(`${surface.width}x${surface.height}`);
    return null;
  }
}

/**
 * オフスクリーン Canvas へ VR 向け高コントラストミニマップを描画し
 * DataURL 接頭辞を除いた純粋 PNG Base64 文字列を返す
 *
 * @param options ビューポート・レイヤー・経路・現在地・背景設定
 * @returns 純粋 PNG Base64 文字列（DOM 非存在時・描画不能時は `null`）
 */
export function renderNavigationMiniMapPngBase64(
  options: RenderNavigationMiniMapOptions,
): string | null {
  const dataUrl = renderNavigationMiniMapDataUrl(options);
  if (!dataUrl || !dataUrl.startsWith(PNG_DATA_URL_PREFIX)) {
    return null;
  }
  return dataUrl.slice(PNG_DATA_URL_PREFIX.length);
}

/**
 * オフスクリーン Canvas へ VR 向け高コントラストミニマップを描画し
 * PNG エンコードを経ずに Raw RGBA8888 ピクセル配列を返す
 *
 * 返却される `rgba` は内部キャッシュ Canvas の再利用で上書きされない独立コピーとなる。
 *
 * @param options ビューポート・レイヤー・経路・現在地・背景設定
 * @returns Raw RGBA 描画結果（DOM 非存在時・描画不能時は `null`）
 */
export function renderNavigationMiniMapRgba(
  options: RenderNavigationMiniMapOptions,
): NavigationMiniMapRgbaResult | null {
  const surface = renderMiniMapToSurface(options);
  if (!surface) return null;

  try {
    const imageData = surface.ctx.getImageData(
      0,
      0,
      surface.width,
      surface.height,
    );
    const data = imageData.data;
    const rgba = new Uint8Array(
      data.buffer,
      data.byteOffset,
      data.byteLength,
    ).slice();
    const aheadDistanceM =
      SELF_POSITION_SCREEN_Y_RATIO *
      surface.height *
      zoomToMetersPerPx(
        options.viewport.zoom,
        options.viewport.center.lat,
        surface.tileSize,
      );
    return {
      width: surface.width,
      height: surface.height,
      rgba,
      zoom: options.viewport.zoom,
      aheadDistanceM,
    };
  } catch {
    miniMapCanvasCache.delete(`${surface.width}x${surface.height}`);
    return null;
  }
}

/**
 * 内部でキャッシュしているサイズ別オフスクリーン Canvas を破棄する
 */
export function clearMiniMapCanvasCache(): void {
  miniMapCanvasCache.clear();
}

/**
 * ズームレベルと緯度から 1px あたりの水平メートル数を算出する
 *
 * @param zoom ズームレベル
 * @param latDeg 緯度（度）
 * @param tileSize タイルサイズ（px）
 * @returns 1px あたりのメートル数
 */
export function zoomToMetersPerPx(
  zoom: number,
  latDeg: number,
  tileSize: number,
): number {
  const cosLat = Math.max(0.05, Math.cos(latDeg * DEG_TO_RAD));
  return (
    ((METERS_PER_PX_Z0 * cosLat) / 2 ** zoom) *
    (MINIMAP_DEFAULT_TILE_SIZE / tileSize)
  );
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function renderMiniMapToSurface(
  options: RenderNavigationMiniMapOptions,
): RenderedMiniMapSurface | null {
  const { viewport } = options;
  const width = Math.round(viewport.widthPx);
  const height = Math.round(viewport.heightPx);
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }

  const canvas = acquireOffscreenCanvas(width, height);
  if (!canvas) return null;

  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const tileSize =
    viewport.tileSize !== undefined &&
    Number.isFinite(viewport.tileSize) &&
    viewport.tileSize > 0
      ? viewport.tileSize
      : MINIMAP_DEFAULT_TILE_SIZE;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const nullImage = (): CanvasImageCacheEntry | null => null;
  const renderParams: MapCanvasRenderParams = {
    ctx,
    viewport: { ...viewport, widthPx: width, heightPx: height },
    theme: options.theme ?? DEFAULT_VR_MINIMAP_THEME,
    background: options.background ?? { kind: "none" },
    layers: filterMiniMapLayers(options.layers),
    selectedFeature: options.selectedFeature ?? null,
    ...(options.highlightedFeatures
      ? { highlightedFeatures: options.highlightedFeatures }
      : {}),
    routePlan: options.routePlan ?? null,
    position: options.position ?? null,
    ...(options.coordinateTransform
      ? { coordinateTransform: options.coordinateTransform }
      : {}),
    getBackgroundImage: options.getBackgroundImage ?? nullImage,
    getTileImage: options.getTileImage ?? nullImage,
  };

  try {
    renderMapCanvasFrame(renderParams);
    return { canvas, ctx, width, height, tileSize };
  } catch {
    miniMapCanvasCache.delete(`${width}x${height}`);
    return null;
  }
}

function acquireOffscreenCanvas(
  width: number,
  height: number,
): HTMLCanvasElement | null {
  if (
    typeof document === "undefined" ||
    typeof document.createElement !== "function"
  ) {
    return null;
  }
  const key = `${width}x${height}`;
  const existing = miniMapCanvasCache.get(key);
  if (existing) {
    // LRU 風に末尾へ移動
    miniMapCanvasCache.delete(key);
    miniMapCanvasCache.set(key, existing);
    return existing;
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  miniMapCanvasCache.set(key, canvas);
  while (miniMapCanvasCache.size > MAX_CACHED_CANVASES) {
    const oldestKey = miniMapCanvasCache.keys().next().value;
    if (oldestKey === undefined) break;
    miniMapCanvasCache.delete(oldestKey);
  }
  return canvas;
}
