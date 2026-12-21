/**
 * 座標変換・Web Mercator タイル算出・地物当たり判定モジュール
 *
 * ブラウザ／Bun 双方で動作する純粋計算のみを収録し、外部ライブラリへ依存しない。
 */

// ─── ② 型インポート ─────────────────────────────────────────

import type {
  GeoBounds,
  GeoPoint,
  GeoPosition,
  MapFeature,
  MapFeatureCollection,
  MapFeatureHit,
  MapGeometry,
  MapLayerSource,
  MapViewport,
  ScreenPoint,
  WorldCoordinateTransform,
  WorldPoint,
  XyzTileRef,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** Web Mercator 投影の安全最大緯度（度） */
export const MAX_MERCATOR_LAT = 85.0511287798066;

/** Web Mercator 既定タイルサイズ（px） */
export const DEFAULT_TILE_SIZE = 256;

/** 同時取得 XYZ タイル数の既定上限 */
export const DEFAULT_MAX_XYZ_TILES = 64;

/** 当たり判定の既定許容距離（CSS px） */
export const DEFAULT_HIT_THRESHOLD_PX = 12;

/** 既定の汎用中立ワールド⇔CRS84 座標変換パラメータ（赤道・本初子午線基準） */
export const DEFAULT_WORLD_COORDINATE_TRANSFORM: WorldCoordinateTransform =
  Object.freeze({
    originX: 0,
    originZ: 0,
    originY: 0,
    originLon: 0,
    originLat: 0,
    metersPerDegreeLon: 111_319.49,
    metersPerDegreeLat: 110_574.27,
    rotationDeg: 0,
    invertZ: false,
  });

const MIN_ZOOM = 0;
const MAX_ZOOM = 22;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** XYZ タイル座標（整数） */
export interface TileCoord {
  /** ズームレベル（0 〜 22） */
  readonly z: number;
  /** タイル列番号（0 〜 2^z - 1） */
  readonly x: number;
  /** タイル行番号（0 〜 2^z - 1） */
  readonly y: number;
}

/** 可視 XYZ タイル列算出のオプション */
export interface XyzTileQueryConfig {
  /** `{z}`, `{x}`, `{y}` を含むタイル URL テンプレート */
  readonly tileUrlTemplate: string;
  /** 最小ズームレベル（0 〜 22） */
  readonly minZoom: number;
  /** 最大ズームレベル（minZoom 〜 22） */
  readonly maxZoom: number;
  /** タイル配信対象の地理境界（省略時は全世界） */
  readonly bounds?: GeoBounds;
  /** タイルサイズ（px、既定 `256`） */
  readonly tileSize?: number;
  /** 返す最大タイル数ガード（既定 `64`、1 以上） */
  readonly maxTiles?: number;
}

/** 地物当たり判定のオプション */
export interface HitTestOptions {
  /** 点・線の許容距離（CSS px、既定 `12`） */
  readonly thresholdPx?: number;
  /** 非表示レイヤーも対象にするか（既定 `false`） */
  readonly includeHidden?: boolean;
}

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * ワールド座標 `(x, y, z)` を CRS84 地理座標 `{ lon, lat, alt }` へ変換する
 *
 * @param point 変換元のワールド座標（メートル）
 * @param transform 座標変換パラメータ
 * @returns 変換後の地理座標（経度・緯度は度、`alt` は標高メートル）
 * @throws `metersPerDegreeLon` または `metersPerDegreeLat` が正の有限値でない場合
 */
export function worldToGeo(
  point: WorldPoint,
  transform: WorldCoordinateTransform,
): GeoPoint {
  assertValidTransform(transform);
  const dx = point.x - transform.originX;
  const dzRaw = point.z - transform.originZ;
  const dz = transform.invertZ ? -dzRaw : dzRaw;
  const rad = (transform.rotationDeg ?? 0) * DEG_TO_RAD;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rx = dx * cos - dz * sin;
  const rz = dx * sin + dz * cos;
  return {
    lon: transform.originLon + rx / transform.metersPerDegreeLon,
    lat: transform.originLat + rz / transform.metersPerDegreeLat,
    alt: point.y - (transform.originY ?? 0),
  };
}

/**
 * CRS84 地理座標 `{ lon, lat, alt }` をワールド座標 `(x, y, z)` へ逆変換する
 *
 * @param geo 変換元の地理座標（経度・緯度は度）
 * @param transform 座標変換パラメータ
 * @returns 変換後のワールド座標（メートル、`alt` 省略時は `originY ?? 0`）
 * @throws `metersPerDegreeLon` または `metersPerDegreeLat` が正の有限値でない場合
 */
export function geoToWorld(
  geo: GeoPoint,
  transform: WorldCoordinateTransform,
): WorldPoint {
  assertValidTransform(transform);
  const rx = (geo.lon - transform.originLon) * transform.metersPerDegreeLon;
  const rz = (geo.lat - transform.originLat) * transform.metersPerDegreeLat;
  const rad = -(transform.rotationDeg ?? 0) * DEG_TO_RAD;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = rx * cos - rz * sin;
  const dz = rx * sin + rz * cos;
  const dzWorld = transform.invertZ ? -dz : dz;
  return {
    x: transform.originX + dx,
    y: (geo.alt ?? 0) + (transform.originY ?? 0),
    z: transform.originZ + dzWorld,
  };
}

/**
 * 地理座標を Web Mercator 基準のスクリーン座標へ投影する
 *
 * @param geo 投影する地理座標
 * @param viewport 現在のビューポート
 * @returns キャンバス左上原点の CSS ピクセル座標
 */
export function projectGeoToScreen(
  geo: GeoPoint,
  viewport: MapViewport,
): ScreenPoint {
  const tileSize = viewport.tileSize ?? DEFAULT_TILE_SIZE;
  const scale = tileSize * 2 ** clamp(viewport.zoom, MIN_ZOOM, MAX_ZOOM);
  const centerWorld = lonLatToNormalizedMercator(
    viewport.center.lon,
    viewport.center.lat,
  );
  const targetWorld = lonLatToNormalizedMercator(geo.lon, geo.lat);
  const dx = (targetWorld.x - centerWorld.x) * scale;
  const dy = (targetWorld.y - centerWorld.y) * scale;
  const bearing = viewport.bearingDeg ?? 0;
  if (bearing === 0 || !Number.isFinite(bearing)) {
    return { x: viewport.widthPx * 0.5 + dx, y: viewport.heightPx * 0.5 + dy };
  }
  const rad = -bearing * DEG_TO_RAD;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: viewport.widthPx * 0.5 + dx * cos - dy * sin,
    y: viewport.heightPx * 0.5 + dx * sin + dy * cos,
  };
}

/**
 * スクリーン座標を Web Mercator 逆投影で地理座標へ変換する
 *
 * @param screen キャンバス左上原点の CSS ピクセル座標
 * @param viewport 現在のビューポート
 * @returns 逆投影された地理座標（経度は `-180〜180` に正規化）
 */
export function unprojectScreenToGeo(
  screen: ScreenPoint,
  viewport: MapViewport,
): GeoPoint {
  const tileSize = viewport.tileSize ?? DEFAULT_TILE_SIZE;
  const scale = tileSize * 2 ** clamp(viewport.zoom, MIN_ZOOM, MAX_ZOOM);
  const centerWorld = lonLatToNormalizedMercator(
    viewport.center.lon,
    viewport.center.lat,
  );
  const sx = screen.x - viewport.widthPx * 0.5;
  const sy = screen.y - viewport.heightPx * 0.5;
  const bearing = viewport.bearingDeg ?? 0;
  let dx = sx;
  let dy = sy;
  if (bearing !== 0 && Number.isFinite(bearing)) {
    const rad = bearing * DEG_TO_RAD;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    dx = sx * cos - sy * sin;
    dy = sx * sin + sy * cos;
  }
  return normalizedMercatorToLonLat(
    centerWorld.x + dx / scale,
    centerWorld.y + dy / scale,
  );
}

/**
 * 複数の FeatureCollection から包含地理境界を算出する
 *
 * @param collections 走査対象の GeoJSON コレクション列
 * @returns すべての有効座標を含む境界矩形（有効座標がない場合は `null`）
 */
export function computeGeoBoundsFromFeatures(
  collections: readonly MapFeatureCollection[],
): GeoBounds | null {
  let minLon = Number.POSITIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLon = Number.NEGATIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;

  const visit = (pos: GeoPosition): void => {
    const lon = pos[0];
    const lat = pos[1];
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
      return;
    }
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  };

  for (const collection of collections) {
    for (const feature of collection.features) {
      visitGeometryPositions(feature.geometry, visit);
    }
  }

  if (!Number.isFinite(minLon)) {
    return null;
  }
  return { minLon, minLat, maxLon, maxLat };
}

/**
 * 地理座標と整数ズームレベルから Web Mercator XYZ タイル番号を算出する
 *
 * @param lon 経度（度）
 * @param lat 緯度（度）
 * @param zoom ズームレベル（0 〜 22 へクランプして整数化）
 * @returns タイル座標 `{ z, x, y }`
 */
export function lonLatToWebMercatorTile(
  lon: number,
  lat: number,
  zoom: number,
): TileCoord {
  const z = clampZoom(zoom);
  const count = 2 ** z;
  const norm = lonLatToNormalizedMercator(lon, lat);
  const x = clamp(Math.floor(norm.x * count), 0, count - 1);
  const y = clamp(Math.floor(norm.y * count), 0, count - 1);
  return { z, x, y };
}

/**
 * Web Mercator XYZ タイル番号から対応する地理境界を算出する
 *
 * @param z ズームレベル（0 〜 22 へクランプして整数化）
 * @param x タイル列番号
 * @param y タイル行番号
 * @returns タイルが覆う `GeoBounds`
 */
export function webMercatorTileToGeoBounds(
  z: number,
  x: number,
  y: number,
): GeoBounds {
  const safeZ = clampZoom(z);
  const count = 2 ** safeZ;
  const safeX = clamp(Math.floor(x), 0, count - 1);
  const safeY = clamp(Math.floor(y), 0, count - 1);
  const nw = normalizedMercatorToLonLat(safeX / count, safeY / count);
  const se = normalizedMercatorToLonLat(
    (safeX + 1) / count,
    (safeY + 1) / count,
  );
  return {
    minLon: nw.lon,
    maxLon: se.lon,
    minLat: se.lat,
    maxLat: nw.lat,
  };
}

/**
 * 現在のビューポートに表示される XYZ タイル一覧を算出する
 *
 * 過剰なタイル要求を防ぐため、`maxTiles` 上限を超える場合は自動的に
 * ズームレベルを下げて安全範囲内へ収める。
 *
 * @param viewport 現在のビューポート
 * @param config タイルソースおよび安全上限設定
 * @returns 描画対象のタイル参照配列
 */
export function computeVisibleXyzTiles(
  viewport: MapViewport,
  config: XyzTileQueryConfig,
): readonly XyzTileRef[] {
  if (
    viewport.widthPx <= 0 ||
    viewport.heightPx <= 0 ||
    !config.tileUrlTemplate
  ) {
    return [];
  }

  const safeMinZoom = clampZoom(config.minZoom);
  const safeMaxZoom = Math.max(safeMinZoom, clampZoom(config.maxZoom));
  const maxTiles = Math.max(
    1,
    Math.floor(config.maxTiles ?? DEFAULT_MAX_XYZ_TILES),
  );

  let targetZoom = clamp(Math.round(viewport.zoom), safeMinZoom, safeMaxZoom);

  const { widthPx: w, heightPx: h } = viewport;
  const corners = [
    unprojectScreenToGeo({ x: 0, y: 0 }, viewport),
    unprojectScreenToGeo({ x: w, y: 0 }, viewport),
    unprojectScreenToGeo({ x: w, y: h }, viewport),
    unprojectScreenToGeo({ x: 0, y: h }, viewport),
  ];
  const lons = corners.map((c) => c.lon);
  const lats = corners.map((c) => c.lat);
  const b = config.bounds;
  const viewMinLon = Math.max(Math.min(...lons), b?.minLon ?? -Infinity);
  const viewMaxLon = Math.min(Math.max(...lons), b?.maxLon ?? Infinity);
  const viewMinLat = Math.max(Math.min(...lats), b?.minLat ?? -Infinity);
  const viewMaxLat = Math.min(Math.max(...lats), b?.maxLat ?? Infinity);

  if (viewMinLon > viewMaxLon || viewMinLat > viewMaxLat) {
    return [];
  }

  // 上限枚数を超える場合は安全側へズームを落として計算する
  let minTile = lonLatToWebMercatorTile(viewMinLon, viewMaxLat, targetZoom);
  let maxTile = lonLatToWebMercatorTile(viewMaxLon, viewMinLat, targetZoom);
  while (targetZoom > safeMinZoom) {
    const count = (maxTile.x - minTile.x + 1) * (maxTile.y - minTile.y + 1);
    if (count <= maxTiles) {
      break;
    }
    targetZoom -= 1;
    minTile = lonLatToWebMercatorTile(viewMinLon, viewMaxLat, targetZoom);
    maxTile = lonLatToWebMercatorTile(viewMaxLon, viewMinLat, targetZoom);
  }

  const results: XyzTileRef[] = [];
  for (let y = minTile.y; y <= maxTile.y; y += 1) {
    for (let x = minTile.x; x <= maxTile.x; x += 1) {
      if (results.length >= maxTiles) {
        return results;
      }
      const tileBounds = webMercatorTileToGeoBounds(targetZoom, x, y);
      if (config.bounds && !boundsIntersect(tileBounds, config.bounds)) {
        continue;
      }
      const url = expandTileUrlTemplate(
        config.tileUrlTemplate,
        targetZoom,
        x,
        y,
      );
      results.push({ z: targetZoom, x, y, url, bounds: tileBounds });
    }
  }
  return results;
}

/**
 * 2 つの地理境界が重なるか判定する
 *
 * @param a 境界 A
 * @param b 境界 B
 * @returns 境界上を含めて交差していれば `true`
 */
export function boundsIntersect(a: GeoBounds, b: GeoBounds): boolean {
  return (
    a.minLon <= b.maxLon &&
    a.maxLon >= b.minLon &&
    a.minLat <= b.maxLat &&
    a.maxLat >= b.minLat
  );
}

/**
 * スクリーン座標に対してレイヤー群の地物当たり判定を行う
 *
 * 優先順位は `Point` → `LineString` / `MultiLineString` → `Polygon` とし、
 * 同一優先度では距離が最小かつより前面（`zIndex` が大きい）の地物を返す。
 *
 * @param screen 判定対象のスクリーン座標
 * @param layers 判定対象のレイヤー配列
 * @param viewport 現在のビューポート
 * @param options 許容距離・非表示レイヤー含有フラグ
 * @returns ヒット情報（該当なしの場合は `null`）
 */
export function hitTestMapFeatures(
  screen: ScreenPoint,
  layers: readonly MapLayerSource[],
  viewport: MapViewport,
  options: HitTestOptions = {},
): MapFeatureHit | null {
  const thresholdPx = options.thresholdPx ?? DEFAULT_HIT_THRESHOLD_PX;
  const includeHidden = options.includeHidden ?? false;

  const sortedLayers = [...layers].sort(
    (a, b) => (b.entry.zIndex ?? 0) - (a.entry.zIndex ?? 0),
  );

  let bestPoint: MapFeatureHit | null = null;
  let bestLine: MapFeatureHit | null = null;
  let bestPolygon: MapFeatureHit | null = null;

  for (const layer of sortedLayers) {
    if (!includeHidden && !layer.visible) {
      continue;
    }
    const features = layer.collection.features;
    for (let i = features.length - 1; i >= 0; i -= 1) {
      const feature = features[i];
      if (!feature) continue;
      const hit = hitTestSingleFeature(
        screen,
        layer.entry.id,
        feature,
        viewport,
        thresholdPx,
      );
      if (!hit) continue;

      if (hit.geometryType === "Point") {
        if (!bestPoint || hit.distancePx < bestPoint.distancePx) {
          bestPoint = hit;
        }
      } else if (
        hit.geometryType === "LineString" ||
        hit.geometryType === "MultiLineString"
      ) {
        if (!bestLine || hit.distancePx < bestLine.distancePx) {
          bestLine = hit;
        }
      } else if (!bestPolygon) {
        bestPolygon = hit;
      }
    }
  }

  return bestPoint ?? bestLine ?? bestPolygon;
}

/**
 * GeoJSON コレクションが平面ワールド座標（`|x| > 180` または `|y| > 90`）を含むか判定する
 *
 * @param collection 判定対象の GeoJSON コレクション
 * @returns 経緯度範囲外の有効座標を 1 点でも含む場合 `true`
 */
export function isPlanarWorldGeoJson(
  collection: MapFeatureCollection,
): boolean {
  let foundPlanar = false;
  for (const feature of collection.features) {
    visitGeometryPositions(feature.geometry, (pos) => {
      if (foundPlanar) return;
      if (
        Number.isFinite(pos[0]) &&
        Number.isFinite(pos[1]) &&
        (Math.abs(pos[0]) > 180 || Math.abs(pos[1]) > 90)
      ) {
        foundPlanar = true;
      }
    });
    if (foundPlanar) return true;
  }
  return false;
}

/**
 * 平面ワールド座標 `[x, z, y?]` の GeoJSON を CRS84 `[lon, lat, alt?]` へ純粋変換する
 *
 * @param collection 変換元の GeoJSON コレクション
 * @param transform 座標変換パラメータ（省略時は `DEFAULT_WORLD_COORDINATE_TRANSFORM`）
 * @returns CRS84 座標へ変換された新しい `MapFeatureCollection`
 */
export function convertWorldGeoJsonToCrs84(
  collection: MapFeatureCollection,
  transform: WorldCoordinateTransform = DEFAULT_WORLD_COORDINATE_TRANSFORM,
): MapFeatureCollection {
  const convertPos = (pos: GeoPosition): GeoPosition => {
    const geo = worldToGeo({ x: pos[0], y: pos[2] ?? 0, z: pos[1] }, transform);
    return pos.length >= 3
      ? [geo.lon, geo.lat, geo.alt ?? 0]
      : [geo.lon, geo.lat];
  };
  return {
    type: "FeatureCollection",
    features: collection.features.map((feature) => ({
      ...feature,
      geometry: convertGeometryPositions(feature.geometry, convertPos),
    })),
  };
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function assertValidTransform(transform: WorldCoordinateTransform): void {
  if (
    !Number.isFinite(transform.originX) ||
    !Number.isFinite(transform.originZ) ||
    !Number.isFinite(transform.originLon) ||
    !Number.isFinite(transform.originLat)
  ) {
    throw new Error("座標変換パラメータの基準点が有限値ではありません。");
  }
  if (
    !Number.isFinite(transform.metersPerDegreeLon) ||
    transform.metersPerDegreeLon <= 0 ||
    !Number.isFinite(transform.metersPerDegreeLat) ||
    transform.metersPerDegreeLat <= 0
  ) {
    throw new Error(
      "座標変換パラメータの縮尺（metersPerDegree）は正の有限値である必要があります。",
    );
  }
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function clampZoom(zoom: number): number {
  return clamp(Math.floor(zoom), MIN_ZOOM, MAX_ZOOM);
}

function lonLatToNormalizedMercator(
  lon: number,
  lat: number,
): { readonly x: number; readonly y: number } {
  const clampedLat = clamp(lat, -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT);
  const sinLat = Math.sin(clampedLat * DEG_TO_RAD);
  const x = (lon + 180) / 360;
  const y = 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
  return { x, y };
}

function normalizedMercatorToLonLat(nx: number, ny: number): GeoPoint {
  const lon = normalizeLongitude(nx * 360 - 180);
  const mercN = Math.PI - 2 * Math.PI * clamp(ny, 0, 1);
  const lat = clamp(
    Math.atan(Math.sinh(mercN)) * RAD_TO_DEG,
    -MAX_MERCATOR_LAT,
    MAX_MERCATOR_LAT,
  );
  return { lon, lat };
}

function normalizeLongitude(lon: number): number {
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && lon > 0 ? 180 : wrapped;
}

function expandTileUrlTemplate(
  template: string,
  z: number,
  x: number,
  y: number,
): string {
  const maxY = 2 ** z - 1;
  return template
    .replaceAll("{z}", String(z))
    .replaceAll("{x}", String(x))
    .replaceAll("{-y}", String(maxY - y))
    .replaceAll("{y}", String(y));
}

function visitGeometryPositions(
  geometry: MapGeometry,
  visit: (pos: GeoPosition) => void,
): void {
  switch (geometry.type) {
    case "Point":
      visit(geometry.coordinates);
      break;
    case "LineString":
      for (const pos of geometry.coordinates) visit(pos);
      break;
    case "MultiLineString":
      for (const line of geometry.coordinates) {
        for (const pos of line) visit(pos);
      }
      break;
    case "Polygon":
      for (const ring of geometry.coordinates) {
        for (const pos of ring) visit(pos);
      }
      break;
  }
}

function convertGeometryPositions(
  geometry: MapGeometry,
  convert: (pos: GeoPosition) => GeoPosition,
): MapGeometry {
  switch (geometry.type) {
    case "Point":
      return { type: "Point", coordinates: convert(geometry.coordinates) };
    case "LineString":
      return {
        type: "LineString",
        coordinates: geometry.coordinates.map(convert),
      };
    case "MultiLineString":
      return {
        type: "MultiLineString",
        coordinates: geometry.coordinates.map((line) => line.map(convert)),
      };
    case "Polygon":
      return {
        type: "Polygon",
        coordinates: geometry.coordinates.map((ring) => ring.map(convert)),
      };
  }
}

function hitTestSingleFeature(
  screen: ScreenPoint,
  layerId: string,
  feature: MapFeature,
  viewport: MapViewport,
  thresholdPx: number,
): MapFeatureHit | null {
  const { geometry } = feature;
  switch (geometry.type) {
    case "Point": {
      const p = projectGeoToScreen(
        { lon: geometry.coordinates[0], lat: geometry.coordinates[1] },
        viewport,
      );
      const dist = Math.hypot(screen.x - p.x, screen.y - p.y);
      return dist <= thresholdPx
        ? { layerId, feature, distancePx: dist, geometryType: "Point" }
        : null;
    }
    case "LineString": {
      const dist = minDistanceToLineString(
        screen,
        geometry.coordinates,
        viewport,
      );
      return dist <= thresholdPx
        ? { layerId, feature, distancePx: dist, geometryType: "LineString" }
        : null;
    }
    case "MultiLineString": {
      let minDist = Number.POSITIVE_INFINITY;
      for (const line of geometry.coordinates) {
        const d = minDistanceToLineString(screen, line, viewport);
        if (d < minDist) minDist = d;
      }
      return minDist <= thresholdPx
        ? {
            layerId,
            feature,
            distancePx: minDist,
            geometryType: "MultiLineString",
          }
        : null;
    }
    case "Polygon": {
      if (isPointInPolygonRings(screen, geometry.coordinates, viewport)) {
        return { layerId, feature, distancePx: 0, geometryType: "Polygon" };
      }
      return null;
    }
  }
}

function minDistanceToLineString(
  point: ScreenPoint,
  coords: readonly GeoPosition[],
  viewport: MapViewport,
): number {
  if (coords.length < 2) {
    const only = coords[0];
    if (!only) return Number.POSITIVE_INFINITY;
    const projected = projectGeoToScreen(
      { lon: only[0], lat: only[1] },
      viewport,
    );
    return Math.hypot(point.x - projected.x, point.y - projected.y);
  }
  let minDist = Number.POSITIVE_INFINITY;
  let prev = projectGeoToScreen(
    { lon: coords[0]![0], lat: coords[0]![1] },
    viewport,
  );
  for (let i = 1; i < coords.length; i += 1) {
    const currPos = coords[i];
    if (!currPos) continue;
    const curr = projectGeoToScreen(
      { lon: currPos[0], lat: currPos[1] },
      viewport,
    );
    const d = distancePointToSegment(point, prev, curr);
    if (d < minDist) minDist = d;
    prev = curr;
  }
  return minDist;
}

function distancePointToSegment(
  p: ScreenPoint,
  a: ScreenPoint,
  b: ScreenPoint,
): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 0) {
    return Math.hypot(p.x - a.x, p.y - a.y);
  }
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq, 0, 1);
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function isPointInPolygonRings(
  point: ScreenPoint,
  rings: readonly (readonly GeoPosition[])[],
  viewport: MapViewport,
): boolean {
  const outer = rings[0];
  if (!outer || outer.length < 3) return false;
  if (!isPointInRing(point, outer, viewport)) return false;
  for (let r = 1; r < rings.length; r += 1) {
    const hole = rings[r];
    if (hole && hole.length >= 3 && isPointInRing(point, hole, viewport)) {
      return false;
    }
  }
  return true;
}

function isPointInRing(
  point: ScreenPoint,
  ring: readonly GeoPosition[],
  viewport: MapViewport,
): boolean {
  let inside = false;
  const projected = ring.map((pos) =>
    projectGeoToScreen({ lon: pos[0], lat: pos[1] }, viewport),
  );
  for (let i = 0, j = projected.length - 1; i < projected.length; j = i++) {
    const pi = projected[i];
    const pj = projected[j];
    if (!pi || !pj) continue;
    const intersects =
      pi.y > point.y !== pj.y > point.y &&
      point.x <
        ((pj.x - pi.x) * (point.y - pi.y)) / (pj.y - pi.y || 1e-12) + pi.x;
    if (intersects) inside = !inside;
  }
  return inside;
}
