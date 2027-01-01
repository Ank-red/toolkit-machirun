/**
 * VR ミニマップ再描画制御・Raw RGBA パック・最新 1 件合流送信スケジューラ
 *
 * 速度バケット量子化、静止ヒステリシス、可視ゲート、参照 ID ベースの地物更新検知、 および非同期送信の最新 1 件コアレシングを一括提供する。
 */

// ─── ② 型インポート ─────────────────────────────────────────

import type {
  MapLayerSource,
  MapOrientationMode,
  PositionSnapshot,
  RoutePlan,
  RouteProgress,
  WorldCoordinateTransform,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** 自動ズーム用の速度バケットしきい値（m/s） */
export const VR_MINIMAP_SPEED_BUCKETS_MPS: readonly number[] = [0, 6, 13, 22];

/** ミニマップ再描画を発生させる水平移動距離のしきい値（メートル） */
export const VR_MINIMAP_MOVE_THRESHOLD_M = 1.5;

/** ミニマップ再描画を発生させる進行方位変化のしきい値（度） */
export const VR_MINIMAP_YAW_THRESHOLD_DEG = 4.0;

/** 移動中のミニマップ最小描画間隔（ミリ秒、最大約 2.2 Hz） */
export const VR_MINIMAP_SYNC_INTERVAL_MS = 450;

/** Raw RGBA ミニマップフレームの先頭ヘッダ長（width: u32 LE, height: u32 LE） */
export const VR_MINIMAP_RAW_HEADER_BYTES = 8;

/** 各辺の最大許可ピクセル寸法（`toolkit-vr` の上限と一致） */
export const VR_MINIMAP_MAX_DIMENSION_PX = 1024;

/** プレビュー更新の最小間隔（ミリ秒、最大 1 Hz） */
export const VR_PREVIEW_REFRESH_INTERVAL_MS = 1000;

/** 配置方式ごとのミニマップ描画目標サイズ（px） */
export const VR_MINI_MAP_SIZE_BY_PLACEMENT: Record<
  "wrist" | "headLocked",
  { readonly widthPx: number; readonly heightPx: number }
> = {
  wrist: { widthPx: 464, heightPx: 471 },
  headLocked: { widthPx: 472, heightPx: 340 },
};

/** 手首表示時に共存タブ欄（ピア 2 件以上）を確保した際のミニマップ描画高さ（px） */
export const VR_WRIST_MINI_MAP_WITH_TABS_HEIGHT_PX = 417;

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** ミニマップ再描画キャッシュキー生成の入力 */
export interface VrMiniMapRenderKeyInput {
  /** パネル配置方式 */
  readonly placement: "wrist" | "headLocked";
  /** 地図回転モード（北が上 / 進行方向が上） */
  readonly orientationMode: MapOrientationMode;
  /** 描画目標サイズ（px） */
  readonly size: { readonly widthPx: number; readonly heightPx: number };
  /** 現在の地図レイヤー配列 */
  readonly layers: readonly MapLayerSource[];
  /** ワールド⇔地理座標変換 */
  readonly transform: WorldCoordinateTransform;
  /** 案内中の経路計画 */
  readonly routePlan: RoutePlan | null;
  /** 最新の経路進行状況 */
  readonly routeProgress: RouteProgress | null;
  /** 最新の現在地スナップショット */
  readonly currentPosition: PositionSnapshot | null;
  /** 現在地未取得時の地図中心座標 */
  readonly mapCenter: { readonly lon: number; readonly lat: number };
}

/** 静止ヒステリシス判定用の前回描画スナップショット */
export interface VrMiniMapRenderSnapshot {
  /** 姿勢を除く静的コンテキストキー（配置・回転・サイズ・レイヤー・変換・経路・速度バケット） */
  readonly contextKey: string;
  /** 描画基準ワールド X 座標（現在地未取得時は `null`） */
  readonly x: number | null;
  /** 描画基準ワールド Z 座標（現在地未取得時は `null`） */
  readonly z: number | null;
  /** 描画基準方位角（度、北上固定または未取得時は `null`） */
  readonly yawDeg: number | null;
  /** 現在地未取得時の地図中心経度 */
  readonly centerLon: number | null;
  /** 現在地未取得時の地図中心緯度 */
  readonly centerLat: number | null;
  /** 距離計算に使用する経度 1 度あたりメートル数 */
  readonly metersPerDegreeLon: number;
  /** 距離計算に使用する緯度 1 度あたりメートル数 */
  readonly metersPerDegreeLat: number;
}

/** 可視状態ゲート判定入力 */
export interface VrMiniMapVisibilityGateInput {
  /** 設定画面のプレビュー表示中フラグ */
  readonly previewVisible: boolean;
  /** VR オーバーレイ稼働状態（必要項目のみ） */
  readonly status: {
    readonly running: boolean;
    readonly steamvrConnected: boolean;
    readonly visible: boolean;
    readonly isActivePeer: boolean;
  };
  /** 現在のパネル配置方式 */
  readonly placement: "wrist" | "headLocked";
}

/** 最新 1 件合流型ミニマップ送信ストリーマの設定 */
export interface MiniMapStreamerOptions<TPayload> {
  /** 送信先非同期関数（実行中に届いた最新要求 1 件のみ終了後に再送） */
  readonly send: (payload: TPayload) => Promise<void>;
  /** 最小送信間隔（ミリ秒、既定 `450`） */
  readonly minIntervalMs?: number;
  /** 時刻取得関数（テスト用、既定 `Date.now`） */
  readonly nowFn?: () => number;
  /** 送信エラー通知コールバック（省略可） */
  readonly onError?: (err: unknown) => void;
}

/** 最新 1 件合流型ミニマップ送信ストリーマ */
export interface MiniMapStreamer<TPayload> {
  /** 送信を要求する（送信中または待機中は最新 1 件へ上書き合流） */
  readonly enqueue: (payload: TPayload) => void;
  /** 待機中の送信と次回スロットルをリセットする */
  readonly clear: () => void;
}

// ─── ⑤ 公開関数・クラス ─────────────────────────────────────

const objectRefIds = new WeakMap<object, number>();
let nextObjectRefId = 1;

function getObjectRefId(obj: object): number {
  const existing = objectRefIds.get(obj);
  if (existing !== undefined) return existing;
  const id = nextObjectRefId++;
  objectRefIds.set(obj, id);
  return id;
}

/** 速度（m/s）を自動ズーム用の離散バケット値（`0` / `6` / `13` / `22`）へ量子化する */
export function bucketMiniMapSpeedMps(speedMps: number | undefined): number {
  if (speedMps === undefined || !Number.isFinite(speedMps) || speedMps < 6) {
    return 0;
  }
  if (speedMps < 13) return 6;
  if (speedMps < 22) return 13;
  return 22;
}

/** パネル配置方式と共存ピア数に対応するミニマップ描画サイズ（px）を返す */
export function resolveVrMiniMapSize(
  placement: "wrist" | "headLocked",
  peerCount: number = 0,
): {
  readonly widthPx: number;
  readonly heightPx: number;
} {
  if (placement === "wrist") {
    return {
      widthPx: VR_MINI_MAP_SIZE_BY_PLACEMENT.wrist.widthPx,
      heightPx:
        peerCount >= 2
          ? VR_WRIST_MINI_MAP_WITH_TABS_HEIGHT_PX
          : VR_MINI_MAP_SIZE_BY_PLACEMENT.wrist.heightPx,
    };
  }
  return VR_MINI_MAP_SIZE_BY_PLACEMENT[placement];
}

/**
 * 姿勢を除くミニマップ描画コンテキストキーを生成する
 *
 * レイヤーは参照 ID を用いるため、地物件数が同じデータ差し替えでも確実に再描画を検知する。
 */
export function buildVrMiniMapContextKey(
  input: VrMiniMapRenderKeyInput,
): string {
  const layerSig = input.layers
    .map(
      (layer) =>
        `${layer.entry.id}:${layer.visible ? 1 : 0}:${getObjectRefId(layer.collection)}:${getObjectRefId(layer.collection.features)}`,
    )
    .join(",");
  const speedBucket = bucketMiniMapSpeedMps(input.currentPosition?.speedMps);
  const routeSig = input.routePlan
    ? `r:${getObjectRefId(input.routePlan)}:${Math.round(input.routePlan.totalDistanceM)}:${input.routeProgress?.nextStepIndex ?? -1}`
    : "r:none";
  const t = input.transform;
  const transformSig = [
    t.originLon.toFixed(5),
    t.originLat.toFixed(5),
    t.metersPerDegreeLon.toFixed(2),
    t.metersPerDegreeLat.toFixed(2),
    (t.rotationDeg ?? 0).toFixed(2),
    t.invertZ ? 1 : 0,
  ].join(",");
  return `${input.placement}|${input.orientationMode}|${input.size.widthPx}x${input.size.heightPx}|s:${speedBucket}|${routeSig}|${layerSig}|${transformSig}`;
}

/** ミニマップ再描画の要否判定に使うキャッシュキーを生成する */
export function buildVrMiniMapRenderKey(
  input: VrMiniMapRenderKeyInput,
): string {
  const contextKey = buildVrMiniMapContextKey(input);
  const posSig = input.currentPosition
    ? `p:${input.currentPosition.x.toFixed(1)},${input.currentPosition.z.toFixed(1)},${input.orientationMode === "heading-up" ? Math.round(input.currentPosition.yawDeg ?? 0) : 0}`
    : `c:${input.mapCenter.lon.toFixed(5)},${input.mapCenter.lat.toFixed(5)}`;
  return `${contextKey}|${posSig}`;
}

/** ヒステリシス判定用の現在ミニマップ描画スナップショットを生成する */
export function createVrMiniMapRenderSnapshot(
  input: VrMiniMapRenderKeyInput,
): VrMiniMapRenderSnapshot {
  const contextKey = buildVrMiniMapContextKey(input);
  const pos = input.currentPosition;
  if (pos) {
    const yawDeg =
      input.orientationMode === "heading-up" &&
      pos.yawDeg !== undefined &&
      Number.isFinite(pos.yawDeg)
        ? pos.yawDeg
        : null;
    return {
      contextKey,
      x: pos.x,
      z: pos.z,
      yawDeg,
      centerLon: null,
      centerLat: null,
      metersPerDegreeLon: input.transform.metersPerDegreeLon,
      metersPerDegreeLat: input.transform.metersPerDegreeLat,
    };
  }
  return {
    contextKey,
    x: null,
    z: null,
    yawDeg: null,
    centerLon: input.mapCenter.lon,
    centerLat: input.mapCenter.lat,
    metersPerDegreeLon: input.transform.metersPerDegreeLon,
    metersPerDegreeLat: input.transform.metersPerDegreeLat,
  };
}

/** 2 つの角度（度）の最小差（0〜180°）を計算する */
export function computeAngularDiffDeg(a: number, b: number): number {
  const diff = Math.abs((((a - b) % 360) + 360) % 360);
  return diff > 180 ? 360 - diff : diff;
}

/** 前回描画スナップショットからの変化に基づきミニマップを再描画すべきか判定する */
export function shouldRerenderVrMiniMap(
  prev: VrMiniMapRenderSnapshot | null,
  next: VrMiniMapRenderSnapshot,
): boolean {
  if (!prev) return true;
  if (prev.contextKey !== next.contextKey) return true;

  if (next.x !== null && next.z !== null) {
    if (prev.x === null || prev.z === null) return true;
    const moveDistM = Math.hypot(next.x - prev.x, next.z - prev.z);
    if (moveDistM >= VR_MINIMAP_MOVE_THRESHOLD_M) return true;

    if (next.yawDeg !== null || prev.yawDeg !== null) {
      if (next.yawDeg === null || prev.yawDeg === null) return true;
      if (
        computeAngularDiffDeg(next.yawDeg, prev.yawDeg) >=
        VR_MINIMAP_YAW_THRESHOLD_DEG
      ) {
        return true;
      }
    }
    return false;
  }

  if (prev.x !== null || prev.z !== null) return true;
  if (
    prev.centerLon === null ||
    prev.centerLat === null ||
    next.centerLon === null ||
    next.centerLat === null
  ) {
    return true;
  }
  const eastM = (next.centerLon - prev.centerLon) * next.metersPerDegreeLon;
  const northM = (next.centerLat - prev.centerLat) * next.metersPerDegreeLat;
  return Math.hypot(eastM, northM) >= VR_MINIMAP_MOVE_THRESHOLD_M;
}

/** 可視状態に基づきミニマップ描画を実行すべきか判定する */
export function shouldRenderVrMiniMapForState(
  input: VrMiniMapVisibilityGateInput,
): boolean {
  if (input.previewVisible) return true;
  if (!input.status.running || !input.status.steamvrConnected) {
    return false;
  }
  if (input.placement === "headLocked") {
    return true;
  }
  return input.status.visible && input.status.isActivePeer;
}

/** 可視状態と前回更新時刻からプレビュー更新を実行すべきか判定する */
export function shouldExecuteVrPreviewRefresh(input: {
  readonly previewVisible: boolean;
  readonly isRenderingPreview: boolean;
  readonly force: boolean;
  readonly elapsedMs: number;
}): boolean {
  if (!input.previewVisible || input.isRenderingPreview) return false;
  if (input.force) return true;
  return input.elapsedMs >= VR_PREVIEW_REFRESH_INTERVAL_MS;
}

/**
 * Raw RGBA ミニマップフレームを Tauri Raw IPC 用バイナリへパックする
 *
 * 形式（Little-Endian）: 先頭 8 バイト `[width: u32, height: u32]` ＋ RGBA8888 生バイト列。
 */
export function packMiniMapRawFrame(frame: {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}): Uint8Array {
  const width = Math.trunc(frame.width);
  const height = Math.trunc(frame.height);
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    width > VR_MINIMAP_MAX_DIMENSION_PX ||
    height > VR_MINIMAP_MAX_DIMENSION_PX
  ) {
    throw new Error(`ミニマップ寸法が不正です: ${width}x${height}`);
  }
  const expectedLen = width * height * 4;
  if (frame.rgba.byteLength !== expectedLen) {
    throw new Error(
      `ミニマップ RGBA バイト長が不正です (expected=${expectedLen}, actual=${frame.rgba.byteLength})`,
    );
  }
  const payload = new Uint8Array(VR_MINIMAP_RAW_HEADER_BYTES + expectedLen);
  const view = new DataView(payload.buffer);
  view.setUint32(0, width, true);
  view.setUint32(4, height, true);
  payload.set(frame.rgba, VR_MINIMAP_RAW_HEADER_BYTES);
  return payload;
}

/** 非同期送信中に溜まった要求を最新 1 件へ合流させるミニマップ送信ストリーマを生成する */
export function createMiniMapStreamer<TPayload>(
  options: MiniMapStreamerOptions<TPayload>,
): MiniMapStreamer<TPayload> {
  const minIntervalMs = Math.max(0, options.minIntervalMs ?? 0);
  const nowFn = options.nowFn ?? Date.now;
  let inFlight = false;
  let hasPending = false;
  let pending: TPayload | undefined;
  let lastSentAtMs = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const pump = (): void => {
    if (inFlight || !hasPending) return;
    const elapsed = nowFn() - lastSentAtMs;
    if (minIntervalMs > 0 && elapsed < minIntervalMs) {
      if (timer === null) {
        timer = setTimeout(() => {
          timer = null;
          pump();
        }, minIntervalMs - elapsed);
      }
      return;
    }

    const payload = pending as TPayload;
    hasPending = false;
    pending = undefined;
    inFlight = true;
    lastSentAtMs = nowFn();

    Promise.resolve()
      .then(() => options.send(payload))
      .catch((err: unknown) => {
        options.onError?.(err);
      })
      .finally(() => {
        inFlight = false;
        if (hasPending) pump();
      });
  };

  return {
    enqueue(payload: TPayload): void {
      pending = payload;
      hasPending = true;
      pump();
    },
    clear(): void {
      clearTimer();
      hasPending = false;
      pending = undefined;
    },
  };
}

/** 静止ヒステリシス・可視ゲート・スロットルを保持するミニマップ同期スケジューラ */
export class VrMiniMapSyncScheduler {
  readonly #minIntervalMs: number;
  #lastSnapshot: VrMiniMapRenderSnapshot | null = null;
  #lastRenderedAtMs = Number.NEGATIVE_INFINITY;

  constructor(minIntervalMs: number = VR_MINIMAP_SYNC_INTERVAL_MS) {
    this.#minIntervalMs = Math.max(0, minIntervalMs);
  }

  /** 可視状態から描画すべきかを判定する */
  shouldRender(gate: VrMiniMapVisibilityGateInput): boolean {
    return this.#minIntervalMs >= 0 && shouldRenderVrMiniMapForState(gate);
  }

  /** 描画が必要であれば `render()` を呼び出し Raw フレームを返す（不要時は `null`） */
  renderPackedFrameIfNeeded(
    input: VrMiniMapRenderKeyInput,
    render: () => {
      readonly width: number;
      readonly height: number;
      readonly rgba: Uint8Array;
    } | null,
    options: { readonly force?: boolean; readonly nowMs?: number } = {},
  ): Uint8Array | null {
    const force = options.force === true;
    const nowMs = options.nowMs ?? Date.now();
    const snapshot = createVrMiniMapRenderSnapshot(input);
    const contextChanged =
      this.#lastSnapshot === null ||
      this.#lastSnapshot.contextKey !== snapshot.contextKey;

    if (!force && !shouldRerenderVrMiniMap(this.#lastSnapshot, snapshot)) {
      return null;
    }
    if (
      !force &&
      !contextChanged &&
      nowMs - this.#lastRenderedAtMs < this.#minIntervalMs
    ) {
      return null;
    }

    const frame = render();
    if (!frame) return null;
    this.#lastSnapshot = snapshot;
    this.#lastRenderedAtMs = nowMs;
    return packMiniMapRawFrame(frame);
  }

  /** 保持中の描画スナップショットとスロットル時刻を初期化する */
  reset(): void {
    this.#lastSnapshot = null;
    this.#lastRenderedAtMs = Number.NEGATIVE_INFINITY;
  }
}
