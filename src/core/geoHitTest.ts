/**
 * 地図地物のスクリーン空間当たり判定モジュール（`./geo.ts` から再エクスポート）
 *
 * ブラウザ／Bun 双方で動作する純粋計算のみを収録し、外部ライブラリへ依存しない。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import { projectGeoToScreen } from "./geo.ts";

// ─── ② 型インポート ─────────────────────────────────────────

import type {
  GeoPosition,
  MapFeature,
  MapFeatureHit,
  MapLayerSource,
  MapViewport,
  ScreenPoint,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** 当たり判定の既定許容距離（CSS px） */
export const DEFAULT_HIT_THRESHOLD_PX = 12;

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** 地物当たり判定のオプション */
export interface HitTestOptions {
  /** 点・線の許容距離（CSS px、既定 `12`） */
  readonly thresholdPx?: number;
  /** 非表示レイヤーも対象にするか（既定 `false`） */
  readonly includeHidden?: boolean;
}

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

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

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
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
