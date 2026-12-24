import { renderMapCanvasFrame } from "./mapCanvasRenderer.js";
export const DEFAULT_VR_MINIMAP_THEME = Object.freeze({
  bgSurface: "#0b1220",
  outlineColor: "#334155",
  primaryColor: "#38bdf8",
  onSurfaceColor: "#f8fafc",
});
export const SELF_POSITION_SCREEN_Y_RATIO = 0.7;
export const METERS_PER_PX_Z0 = 156543.03392;
export const MINIMAP_DEFAULT_TILE_SIZE = 256;
const PNG_DATA_URL_PREFIX = "data:image/png;base64,";
const MAX_CACHED_CANVASES = 8;
const DEG_TO_RAD = Math.PI / 180;
const miniMapCanvasCache = new Map();
export function filterMiniMapLayers(layers) {
  return layers.filter(
    (layer) =>
      layer.entry.category === "building" ||
      layer.entry.category === "plaza" ||
      layer.entry.category === "road" ||
      layer.entry.category === "railway",
  );
}
export function renderNavigationMiniMapDataUrl(options) {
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
export function renderNavigationMiniMapPngBase64(options) {
  const dataUrl = renderNavigationMiniMapDataUrl(options);
  if (!dataUrl || !dataUrl.startsWith(PNG_DATA_URL_PREFIX)) {
    return null;
  }
  return dataUrl.slice(PNG_DATA_URL_PREFIX.length);
}
export function renderNavigationMiniMapRgba(options) {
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
export function clearMiniMapCanvasCache() {
  miniMapCanvasCache.clear();
}
export function zoomToMetersPerPx(zoom, latDeg, tileSize) {
  const cosLat = Math.max(0.05, Math.cos(latDeg * DEG_TO_RAD));
  return (
    ((METERS_PER_PX_Z0 * cosLat) / 2 ** zoom) *
    (MINIMAP_DEFAULT_TILE_SIZE / tileSize)
  );
}
function renderMiniMapToSurface(options) {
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
  const nullImage = () => null;
  const renderParams = {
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
function acquireOffscreenCanvas(width, height) {
  if (
    typeof document === "undefined" ||
    typeof document.createElement !== "function"
  ) {
    return null;
  }
  const key = `${width}x${height}`;
  const existing = miniMapCanvasCache.get(key);
  if (existing) {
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
