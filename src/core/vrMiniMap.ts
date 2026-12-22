/**
 * VR ミニマップ用自動ズームビューポート算出・オフスクリーン描画モジュール
 *
 * 進行方向上（Heading-Up）の前方バイアス中心計算、道なり巡航／交差点接近の
 * 滑らかな自動ズーム補間、およびサイズ別キャッシュ付きオフスクリーン Canvas による
 * 高コントラスト PNG DataURL / Base64 出力を提供する。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import { geoToWorld, worldToGeo } from "./geo.ts";
import { renderMapCanvasFrame } from "./mapCanvasRenderer.ts";
import { distance3D, projectPointToSegment2D } from "./roadGraph.ts";

// ─── ② 型インポート ─────────────────────────────────────────

import type {
  CanvasImageCacheEntry,
  CanvasThemeColors,
} from "./mapCanvasBackground.ts";
import type { MapCanvasRenderParams } from "./mapCanvasRenderer.ts";
import type {
  GeoPoint,
  MapBackgroundConfig,
  MapFeature,
  MapLayerSource,
  MapSearchResult,
  MapViewport,
  PositionSample,
  PositionSnapshot,
  RoadGraph,
  RoadNode,
  RoutePlan,
  RouteProgress,
  WorldCoordinateTransform,
  WorldPoint,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

export { renderMapCanvasFrame };
export type { CanvasThemeColors, MapCanvasRenderParams };

/** VR ミニマップ既定の高コントラストダークテーマ */
export const DEFAULT_VR_MINIMAP_THEME: CanvasThemeColors = Object.freeze({
  bgSurface: "#0b1220",
  outlineColor: "#334155",
  primaryColor: "#38bdf8",
  onSurfaceColor: "#f8fafc",
});

/** 自動ズームの下限（広域側） */
export const MIN_MINIMAP_ZOOM = 15.2;

/** 自動ズームの上限（拡大側） */
export const MAX_MINIMAP_ZOOM = 18.6;

/** フレーム間ズーム指数平滑の既定係数（0〜1） */
export const DEFAULT_MINIMAP_ZOOM_SMOOTHING = 0.35;

/** 道なり巡航時の前方可視距離（メートル） */
export const DEFAULT_CRUISING_AHEAD_M = 130;

/** 交差点フレーミング遷移開始距離（メートル） */
const INTERSECTION_TRANSITION_START_M = 250;

/** 交差点フレーミング遷移幅（メートル: 250m → 190m） */
const INTERSECTION_TRANSITION_SPAN_M = 60;

/** 交差点先の進行方向判別用ルックアヘッド距離（メートル） */
const INTERSECTION_LOOKAHEAD_M = 30;

/** 道路グラフフォールバック時の前方交差点検知上限距離（メートル） */
const ROAD_GRAPH_INTERSECTION_MAX_M = 220;

/** 道路グラフフォールバック時の階層一致許容鉛直差（メートル） */
const ROAD_GRAPH_INTERSECTION_MAX_ELEV_DIFF_M = 4.0;

/** 現在地の縦方向画面比率（上から 70%） */
const SELF_POSITION_SCREEN_Y_RATIO = 0.7;

/** 前方中心シフト量（画面高さ比: 0.70 - 0.50 = 0.20） */
const FORWARD_CENTER_SHIFT_RATIO = 0.2;

/** 交差点フレーミング時の上端余白比率 */
const TOP_FRAMING_MARGIN_RATIO = 0.08;

/** 交差点フレーミング時の左右片側有効幅比率（中心から 0.41 * widthPx） */
const LATERAL_USABLE_HALF_WIDTH_RATIO = 0.41;

/** Web Mercator ズーム 0・赤道上の 1px あたりメートル数 */
const METERS_PER_PX_Z0 = 156_543.03392;

/** 既定タイルサイズ（px） */
const DEFAULT_TILE_SIZE = 256;

/** PNG DataURL 接頭辞 */
const PNG_DATA_URL_PREFIX = "data:image/png;base64,";

/** オフスクリーン Canvas キャッシュの最大サイズ種別数 */
const MAX_CACHED_CANVASES = 8;

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/** サイズキー（`WxH`）ごとのオフスクリーン Canvas 再利用キャッシュ */
const miniMapCanvasCache = new Map<string, HTMLCanvasElement>();

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** 自動ズームミニマップの現在位置・方位入力 */
export interface MiniMapPositionInput {
  /** ワールド X 座標（メートル） */
  readonly x: number;
  /** ワールド Y 座標（メートル） */
  readonly y: number;
  /** ワールド Z 座標（メートル） */
  readonly z: number;
  /** 真北基準の進行方位角（度、0〜360、北=0°・東=90°時計回り、省略可） */
  readonly yawDeg?: number;
  /** 移動速度（メートル/秒、0 以上、省略可） */
  readonly speedMps?: number;
}

/** `computeAutoZoomMiniMapViewport` の入力オプション */
export interface AutoZoomMiniMapViewportOptions {
  /** 現在位置および進行方位 */
  readonly position: MiniMapPositionInput;
  /** ミニマップ幅（CSS px、正値） */
  readonly widthPx: number;
  /** ミニマップ高さ（CSS px、正値） */
  readonly heightPx: number;
  /** ワールド⇔CRS84 地理座標変換パラメータ */
  readonly coordinateTransform: WorldCoordinateTransform;
  /** 案内中の経路計画（未設定時は `null` または省略） */
  readonly routePlan?: RoutePlan | null;
  /** 経路進行状況（未設定時は `null` または省略） */
  readonly routeProgress?: RouteProgress | null;
  /** 経路未設定時の交差点検知に用いる道路グラフ（省略可） */
  readonly roadGraph?: RoadGraph | null;
  /** 前フレームのズーム値（指数平滑用、範囲外・非有限値は安全にクランプ） */
  readonly previousZoom?: number;
  /** 進行方向上（Heading-Up）にするか（既定 `true`、`false` で North-Up） */
  readonly headingUp?: boolean;
  /** ズーム平滑化係数（0 < alpha <= 1、既定 `0.35`） */
  readonly zoomSmoothingAlpha?: number;
  /** タイル 1 辺の基準ピクセル数（既定 `256`） */
  readonly tileSize?: number;
}

/** `renderNavigationMiniMapDataUrl` / `renderNavigationMiniMapPngBase64` の入力オプション */
export interface RenderNavigationMiniMapOptions {
  /** 描画に使用するビューポート */
  readonly viewport: MapViewport;
  /** 表示対象のレイヤー群 */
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

interface UpcomingIntersectionTarget {
  readonly point: WorldPoint;
  readonly lookaheadPoint: WorldPoint;
  readonly distanceM: number;
}

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * 進行方向上（Heading-Up）の前方バイアス中心と交差点接近対応の自動ズームを持つ
 * VR ミニマップ用 `MapViewport` を算出する
 *
 * - 回転角 `bearingDeg` は `headingUp === false` のとき `0`、それ以外は
 *   `position.yawDeg`（有効時）→ 経路進行方向接線角 → `0` の優先順で決定する。
 * - 道なり巡航時は前方可視距離 `130m` を基準に拡大し、次交差点まで `250m` 以内に
 *   接近すると `250m → 190m` の遷移帯で滑らかに交差点＋旋回先 `30m` 地点が
 *   画面内へ収まる距離へ補間する。
 * - `previousZoom` 指定時は指数平滑（既定係数 `0.35`）を適用し、`[15.2, 18.6]` へクランプする。
 * - 現在地がミニマップ上から約 `70%` の位置に来るよう、中心を前方へ `0.20 * visibleHeightM` シフトする。
 *
 * @param options 位置・サイズ・座標変換・経路／道路グラフ・前フレームズーム
 * @returns 算出された `MapViewport`
 */
export function computeAutoZoomMiniMapViewport(
  options: AutoZoomMiniMapViewportOptions,
): MapViewport {
  const { position, coordinateTransform } = options;
  const widthPx = Math.max(1, sanitizeFinite(options.widthPx, 360));
  const heightPx = Math.max(1, sanitizeFinite(options.heightPx, 360));
  const tileSize = Math.max(
    1,
    sanitizeFinite(options.tileSize, DEFAULT_TILE_SIZE),
  );
  const headingUp = options.headingUp ?? true;
  const alpha = clamp(
    options.zoomSmoothingAlpha ?? DEFAULT_MINIMAP_ZOOM_SMOOTHING,
    0.01,
    1,
  );

  const posWorld: WorldPoint = {
    x: position.x,
    y: position.y,
    z: position.z,
  };
  const posGeo = worldToGeo(posWorld, coordinateTransform);
  const bearingDeg = resolveBearingDeg(
    headingUp,
    position,
    posWorld,
    coordinateTransform,
    options.routePlan ?? null,
    options.routeProgress ?? null,
  );

  const upcoming = findUpcomingIntersection(
    posWorld,
    posGeo,
    bearingDeg,
    coordinateTransform,
    options.routePlan ?? null,
    options.routeProgress ?? null,
    options.roadGraph ?? null,
  );

  const targetAheadM = computeTargetAheadM(
    upcoming,
    posGeo,
    bearingDeg,
    widthPx,
    heightPx,
    coordinateTransform,
  );

  const rawZoom = clamp(
    aheadDistanceToZoom(targetAheadM, heightPx, posGeo.lat, tileSize),
    MIN_MINIMAP_ZOOM,
    MAX_MINIMAP_ZOOM,
  );
  const zoom =
    options.previousZoom !== undefined && Number.isFinite(options.previousZoom)
      ? clamp(
          options.previousZoom + (rawZoom - options.previousZoom) * alpha,
          MIN_MINIMAP_ZOOM,
          MAX_MINIMAP_ZOOM,
        )
      : rawZoom;

  const metersPerPx = zoomToMetersPerPx(zoom, posGeo.lat, tileSize);
  const visibleHeightM = heightPx * metersPerPx;
  const shiftM = FORWARD_CENTER_SHIFT_RATIO * visibleHeightM;
  const center = offsetGeoAlongBearing(
    posGeo,
    bearingDeg,
    shiftM,
    coordinateTransform,
  );

  return {
    center,
    zoom,
    widthPx,
    heightPx,
    tileSize,
    bearingDeg,
  };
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

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const nullImage = (): CanvasImageCacheEntry | null => null;
  const renderParams: MapCanvasRenderParams = {
    ctx,
    viewport: { ...viewport, widthPx: width, heightPx: height },
    theme: options.theme ?? DEFAULT_VR_MINIMAP_THEME,
    background: options.background ?? { kind: "none" },
    layers: options.layers,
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
    const dataUrl = canvas.toDataURL("image/png");
    return dataUrl.startsWith(PNG_DATA_URL_PREFIX) ? dataUrl : null;
  } catch {
    miniMapCanvasCache.delete(`${width}x${height}`);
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
 * 内部でキャッシュしているサイズ別オフスクリーン Canvas を破棄する
 */
export function clearMiniMapCanvasCache(): void {
  miniMapCanvasCache.clear();
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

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

function resolveBearingDeg(
  headingUp: boolean,
  position: MiniMapPositionInput,
  posWorld: WorldPoint,
  transform: WorldCoordinateTransform,
  routePlan: RoutePlan | null,
  routeProgress: RouteProgress | null,
): number {
  if (!headingUp) return 0;
  if (position.yawDeg !== undefined && Number.isFinite(position.yawDeg)) {
    return wrap360(position.yawDeg);
  }
  if (routePlan && routePlan.points.length >= 2) {
    const refPoint = routeProgress?.snappedPoint ?? posWorld;
    const tangent = computeRouteTangentBearingDeg(
      refPoint,
      routePlan.points,
      transform,
    );
    if (tangent !== null) return tangent;
  }
  return 0;
}

function computeRouteTangentBearingDeg(
  refPoint: WorldPoint,
  points: readonly WorldPoint[],
  transform: WorldCoordinateTransform,
): number | null {
  let bestIdx = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i]!;
    const b = points[i + 1]!;
    if (distance3D(a, b) <= 1e-4) continue;
    const proj = projectPointToSegment2D(refPoint, a, b);
    if (proj.distanceM < bestDist) {
      bestDist = proj.distanceM;
      bestIdx = i;
    }
  }
  const from = points[bestIdx];
  const to = points[bestIdx + 1];
  if (!from || !to || distance3D(from, to) <= 1e-4) return null;
  return computeGeoBearingDeg(
    worldToGeo(from, transform),
    worldToGeo(to, transform),
    transform,
  );
}

function findUpcomingIntersection(
  posWorld: WorldPoint,
  posGeo: GeoPoint,
  bearingDeg: number,
  transform: WorldCoordinateTransform,
  routePlan: RoutePlan | null,
  routeProgress: RouteProgress | null,
  roadGraph: RoadGraph | null,
): UpcomingIntersectionTarget | null {
  if (routePlan && routePlan.steps.length > 0) {
    const startIdx = Math.max(0, routeProgress?.nextStepIndex ?? 0);
    const stepOffsets = computeStepDistanceOffsets(routePlan);
    for (let i = startIdx; i < routePlan.steps.length; i += 1) {
      const step = routePlan.steps[i]!;
      if (step.maneuver === "depart") continue;
      const straightDistM = Math.hypot(
        step.point.x - posWorld.x,
        step.point.z - posWorld.z,
      );
      const distanceM = routeProgress
        ? Math.max(0, (stepOffsets[i] ?? 0) - routeProgress.distanceAlongRouteM)
        : straightDistM;
      const lookaheadPoint = resolveStepLookaheadPoint(
        routePlan,
        i,
        stepOffsets[i],
      );
      return { point: step.point, lookaheadPoint, distanceM };
    }
    return null;
  }

  if (roadGraph && roadGraph.nodes.length > 0 && roadGraph.edges.length > 0) {
    return findUpcomingRoadGraphIntersection(
      posWorld,
      posGeo,
      bearingDeg,
      transform,
      roadGraph,
    );
  }

  return null;
}

function resolveStepLookaheadPoint(
  routePlan: RoutePlan,
  stepIndex: number,
  stepOffsetM?: number,
): WorldPoint {
  const step = routePlan.steps[stepIndex]!;
  if (step.maneuver === "arrive") return step.point;

  const pts = routePlan.points;
  if (pts.length >= 2) {
    const startPos =
      stepOffsetM !== undefined && Number.isFinite(stepOffsetM)
        ? findPointAtRouteOffset(pts, stepOffsetM)
        : null;
    if (startPos) {
      let remaining = INTERSECTION_LOOKAHEAD_M;
      let prev = startPos.point;
      for (let i = startPos.nextVertexIndex; i < pts.length; i += 1) {
        const curr = pts[i]!;
        const segLen = distance3D(prev, curr);
        if (segLen >= remaining && segLen > 1e-4) {
          const t = remaining / segLen;
          return {
            x: prev.x + (curr.x - prev.x) * t,
            y: prev.y + (curr.y - prev.y) * t,
            z: prev.z + (curr.z - prev.z) * t,
          };
        }
        remaining -= segLen;
        prev = curr;
      }
      return pts[pts.length - 1]!;
    }
  }

  const nextStep = routePlan.steps[stepIndex + 1];
  if (nextStep) {
    const segLen = distance3D(step.point, nextStep.point);
    if (segLen > 1e-4) {
      const t = Math.min(1, INTERSECTION_LOOKAHEAD_M / segLen);
      return {
        x: step.point.x + (nextStep.point.x - step.point.x) * t,
        y: step.point.y + (nextStep.point.y - step.point.y) * t,
        z: step.point.z + (nextStep.point.z - step.point.z) * t,
      };
    }
  }
  return step.point;
}

function findPointAtRouteOffset(
  pts: readonly WorldPoint[],
  targetOffsetM: number,
): { point: WorldPoint; nextVertexIndex: number } | null {
  if (pts.length < 2) return null;
  const clampedTarget = Math.max(0, targetOffsetM);
  let cumulative = 0;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const segLen = distance3D(a, b);
    if (segLen <= 1e-4) continue;
    if (cumulative + segLen >= clampedTarget - 1e-4) {
      const t = Math.min(1, Math.max(0, (clampedTarget - cumulative) / segLen));
      return {
        point: {
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
          z: a.z + (b.z - a.z) * t,
        },
        nextVertexIndex: i + 1,
      };
    }
    cumulative += segLen;
  }
  return null;
}

function findUpcomingRoadGraphIntersection(
  posWorld: WorldPoint,
  posGeo: GeoPoint,
  bearingDeg: number,
  transform: WorldCoordinateTransform,
  roadGraph: RoadGraph,
): UpcomingIntersectionTarget | null {
  const degree = new Map<string, number>();
  for (const edge of roadGraph.edges) {
    degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1);
    degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1);
  }

  const rad = bearingDeg * DEG_TO_RAD;
  const sinB = Math.sin(rad);
  const cosB = Math.cos(rad);
  let bestNode: RoadNode | null = null;
  let bestDist = Number.POSITIVE_INFINITY;

  for (const node of roadGraph.nodes) {
    if ((degree.get(node.id) ?? 0) < 3) continue;
    if (
      Math.abs(node.y - posWorld.y) > ROAD_GRAPH_INTERSECTION_MAX_ELEV_DIFF_M
    ) {
      continue;
    }
    const nodeGeo = worldToGeo({ x: node.x, y: node.y, z: node.z }, transform);
    const eastM = (nodeGeo.lon - posGeo.lon) * transform.metersPerDegreeLon;
    const northM = (nodeGeo.lat - posGeo.lat) * transform.metersPerDegreeLat;
    const forwardM = eastM * sinB + northM * cosB;
    const rightM = eastM * cosB - northM * sinB;
    const distM = Math.hypot(eastM, northM);
    if (
      forwardM <= 0 ||
      distM > ROAD_GRAPH_INTERSECTION_MAX_M ||
      Math.abs(rightM) > Math.max(40, forwardM * 0.85)
    ) {
      continue;
    }
    if (distM < bestDist) {
      bestDist = distM;
      bestNode = node;
    }
  }

  if (!bestNode) return null;
  const nodePoint: WorldPoint = {
    x: bestNode.x,
    y: bestNode.y,
    z: bestNode.z,
  };
  const lookaheadGeo = offsetGeoAlongBearing(
    worldToGeo(nodePoint, transform),
    bearingDeg,
    INTERSECTION_LOOKAHEAD_M,
    transform,
  );
  const lookaheadPoint = geoToWorld(lookaheadGeo, transform);
  return { point: nodePoint, lookaheadPoint, distanceM: bestDist };
}

function computeTargetAheadM(
  upcoming: UpcomingIntersectionTarget | null,
  posGeo: GeoPoint,
  bearingDeg: number,
  widthPx: number,
  heightPx: number,
  transform: WorldCoordinateTransform,
): number {
  if (!upcoming || upcoming.distanceM > INTERSECTION_TRANSITION_START_M) {
    return DEFAULT_CRUISING_AHEAD_M;
  }

  const t = clamp(
    (INTERSECTION_TRANSITION_START_M - upcoming.distanceM) /
      INTERSECTION_TRANSITION_SPAN_M,
    0,
    1,
  );
  const baseAheadM = clamp(upcoming.distanceM + 35, 75, 245);
  const requiredAheadM = computeFramingRequiredAheadM(
    [upcoming.point, upcoming.lookaheadPoint],
    posGeo,
    bearingDeg,
    widthPx,
    heightPx,
    transform,
  );
  const framingAheadM = Math.max(baseAheadM, requiredAheadM);
  return (
    DEFAULT_CRUISING_AHEAD_M + (framingAheadM - DEFAULT_CRUISING_AHEAD_M) * t
  );
}

function computeFramingRequiredAheadM(
  targets: readonly WorldPoint[],
  posGeo: GeoPoint,
  bearingDeg: number,
  widthPx: number,
  heightPx: number,
  transform: WorldCoordinateTransform,
): number {
  const rad = bearingDeg * DEG_TO_RAD;
  const sinB = Math.sin(rad);
  const cosB = Math.cos(rad);
  const usableForwardRatio =
    SELF_POSITION_SCREEN_Y_RATIO - TOP_FRAMING_MARGIN_RATIO;
  let requiredAheadM = 0;

  for (const target of targets) {
    const targetGeo = worldToGeo(target, transform);
    const eastM = (targetGeo.lon - posGeo.lon) * transform.metersPerDegreeLon;
    const northM = (targetGeo.lat - posGeo.lat) * transform.metersPerDegreeLat;
    const forwardM = eastM * sinB + northM * cosB;
    const rightM = Math.abs(eastM * cosB - northM * sinB);

    if (forwardM > 0) {
      const forwardReq =
        forwardM * (SELF_POSITION_SCREEN_Y_RATIO / usableForwardRatio);
      if (forwardReq > requiredAheadM) requiredAheadM = forwardReq;
    }
    if (rightM > 0) {
      const metersPerPxNeeded =
        rightM / (LATERAL_USABLE_HALF_WIDTH_RATIO * widthPx);
      const lateralReq =
        SELF_POSITION_SCREEN_Y_RATIO * heightPx * metersPerPxNeeded;
      if (lateralReq > requiredAheadM) requiredAheadM = lateralReq;
    }
  }

  return requiredAheadM;
}

function computeStepDistanceOffsets(routePlan: RoutePlan): number[] {
  const offsets: number[] = [];
  let acc = 0;
  for (const step of routePlan.steps) {
    offsets.push(acc);
    acc += step.distanceM;
  }
  return offsets;
}

function computeGeoBearingDeg(
  from: GeoPoint,
  to: GeoPoint,
  transform: WorldCoordinateTransform,
): number {
  const eastM = (to.lon - from.lon) * transform.metersPerDegreeLon;
  const northM = (to.lat - from.lat) * transform.metersPerDegreeLat;
  return wrap360(Math.atan2(eastM, northM) * RAD_TO_DEG);
}

function offsetGeoAlongBearing(
  origin: GeoPoint,
  bearingDeg: number,
  distanceM: number,
  transform: WorldCoordinateTransform,
): GeoPoint {
  const rad = bearingDeg * DEG_TO_RAD;
  const eastM = Math.sin(rad) * distanceM;
  const northM = Math.cos(rad) * distanceM;
  return {
    lon: origin.lon + eastM / transform.metersPerDegreeLon,
    lat: origin.lat + northM / transform.metersPerDegreeLat,
    ...(origin.alt !== undefined ? { alt: origin.alt } : {}),
  };
}

function aheadDistanceToZoom(
  aheadM: number,
  heightPx: number,
  latDeg: number,
  tileSize: number,
): number {
  const safeAhead = Math.max(1, aheadM);
  const metersPerPx = safeAhead / (SELF_POSITION_SCREEN_Y_RATIO * heightPx);
  const cosLat = Math.max(0.05, Math.cos(latDeg * DEG_TO_RAD));
  return Math.log2(
    (METERS_PER_PX_Z0 * cosLat * (DEFAULT_TILE_SIZE / tileSize)) / metersPerPx,
  );
}

function zoomToMetersPerPx(
  zoom: number,
  latDeg: number,
  tileSize: number,
): number {
  const cosLat = Math.max(0.05, Math.cos(latDeg * DEG_TO_RAD));
  return (
    ((METERS_PER_PX_Z0 * cosLat) / 2 ** zoom) * (DEFAULT_TILE_SIZE / tileSize)
  );
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function sanitizeFinite(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function wrap360(deg: number): number {
  return ((deg % 360) + 360) % 360;
}
