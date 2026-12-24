/**
 * VR ミニマップ再描画制御・Raw RGBA パック・最新 1 件合流送信スケジューラ
 *
 * 速度バケット量子化、静止ヒステリシス、可視ゲート、参照 ID ベースの地物更新検知、
 * および非同期送信の最新 1 件コアレシングを一括提供する。
 */
import type {
  MapLayerSource,
  MapOrientationMode,
  PositionSnapshot,
  RoutePlan,
  RouteProgress,
  WorldCoordinateTransform,
} from "./types.js";
/** 自動ズーム用の速度バケットしきい値（m/s） */
export declare const VR_MINIMAP_SPEED_BUCKETS_MPS: readonly number[];
/** ミニマップ再描画を発生させる水平移動距離のしきい値（メートル） */
export declare const VR_MINIMAP_MOVE_THRESHOLD_M = 1.5;
/** ミニマップ再描画を発生させる進行方位変化のしきい値（度） */
export declare const VR_MINIMAP_YAW_THRESHOLD_DEG = 4;
/** 移動中のミニマップ最小描画間隔（ミリ秒、最大約 2.2 Hz） */
export declare const VR_MINIMAP_SYNC_INTERVAL_MS = 450;
/** Raw RGBA ミニマップフレームの先頭ヘッダ長（width: u32 LE, height: u32 LE） */
export declare const VR_MINIMAP_RAW_HEADER_BYTES = 8;
/** 各辺の最大許可ピクセル寸法（`toolkit-vr` の上限と一致） */
export declare const VR_MINIMAP_MAX_DIMENSION_PX = 1024;
/** プレビュー更新の最小間隔（ミリ秒、最大 1 Hz） */
export declare const VR_PREVIEW_REFRESH_INTERVAL_MS = 1000;
/** 配置方式ごとのミニマップ描画目標サイズ（px） */
export declare const VR_MINI_MAP_SIZE_BY_PLACEMENT: Record<
  "wrist" | "headLocked",
  {
    readonly widthPx: number;
    readonly heightPx: number;
  }
>;
/** 手首表示時に共存タブ欄（ピア 2 件以上）を確保した際のミニマップ描画高さ（px） */
export declare const VR_WRIST_MINI_MAP_WITH_TABS_HEIGHT_PX = 417;
/** ミニマップ再描画キャッシュキー生成の入力 */
export interface VrMiniMapRenderKeyInput {
  /** パネル配置方式 */
  readonly placement: "wrist" | "headLocked";
  /** 地図回転モード（北が上 / 進行方向が上） */
  readonly orientationMode: MapOrientationMode;
  /** 描画目標サイズ（px） */
  readonly size: {
    readonly widthPx: number;
    readonly heightPx: number;
  };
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
  readonly mapCenter: {
    readonly lon: number;
    readonly lat: number;
  };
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
/**
 * 速度（m/s）を自動ズーム用の離散バケット値（`0` / `6` / `13` / `22`）へ量子化する
 */
export declare function bucketMiniMapSpeedMps(
  speedMps: number | undefined,
): number;
/**
 * パネル配置方式と共存ピア数に対応するミニマップ描画サイズ（px）を返す
 */
export declare function resolveVrMiniMapSize(
  placement: "wrist" | "headLocked",
  peerCount?: number,
): {
  readonly widthPx: number;
  readonly heightPx: number;
};
/**
 * 姿勢を除くミニマップ描画コンテキストキーを生成する
 *
 * レイヤーは参照 ID を用いるため、地物件数が同じデータ差し替えでも確実に再描画を検知する。
 */
export declare function buildVrMiniMapContextKey(
  input: VrMiniMapRenderKeyInput,
): string;
/**
 * ミニマップ再描画の要否判定に使うキャッシュキーを生成する
 */
export declare function buildVrMiniMapRenderKey(
  input: VrMiniMapRenderKeyInput,
): string;
/**
 * ヒステリシス判定用の現在ミニマップ描画スナップショットを生成する
 */
export declare function createVrMiniMapRenderSnapshot(
  input: VrMiniMapRenderKeyInput,
): VrMiniMapRenderSnapshot;
/**
 * 2 つの角度（度）の最小差（0〜180°）を計算する
 */
export declare function computeAngularDiffDeg(a: number, b: number): number;
/**
 * 前回描画スナップショットからの変化に基づきミニマップを再描画すべきか判定する
 */
export declare function shouldRerenderVrMiniMap(
  prev: VrMiniMapRenderSnapshot | null,
  next: VrMiniMapRenderSnapshot,
): boolean;
/**
 * 可視状態に基づきミニマップ描画を実行すべきか判定する
 */
export declare function shouldRenderVrMiniMapForState(
  input: VrMiniMapVisibilityGateInput,
): boolean;
/**
 * 可視状態と前回更新時刻からプレビュー更新を実行すべきか判定する
 */
export declare function shouldExecuteVrPreviewRefresh(input: {
  readonly previewVisible: boolean;
  readonly isRenderingPreview: boolean;
  readonly force: boolean;
  readonly elapsedMs: number;
}): boolean;
/**
 * Raw RGBA ミニマップフレームを Tauri Raw IPC 用バイナリへパックする
 *
 * 形式（Little-Endian）: 先頭 8 バイト `[width: u32, height: u32]` ＋ RGBA8888 生バイト列。
 */
export declare function packMiniMapRawFrame(frame: {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}): Uint8Array;
/**
 * 非同期送信中に溜まった要求を最新 1 件へ合流させるミニマップ送信ストリーマを生成する
 */
export declare function createMiniMapStreamer<TPayload>(
  options: MiniMapStreamerOptions<TPayload>,
): MiniMapStreamer<TPayload>;
/**
 * 静止ヒステリシス・可視ゲート・スロットルを保持するミニマップ同期スケジューラ
 */
export declare class VrMiniMapSyncScheduler {
  #private;
  constructor(minIntervalMs?: number);
  /** 可視状態から描画すべきかを判定する */
  shouldRender(gate: VrMiniMapVisibilityGateInput): boolean;
  /**
   * 描画が必要であれば `render()` を呼び出し Raw フレームを返す（不要時は `null`）
   */
  renderPackedFrameIfNeeded(
    input: VrMiniMapRenderKeyInput,
    render: () => {
      readonly width: number;
      readonly height: number;
      readonly rgba: Uint8Array;
    } | null,
    options?: {
      readonly force?: boolean;
      readonly nowMs?: number;
    },
  ): Uint8Array | null;
  /** 保持中の描画スナップショットとスロットル時刻を初期化する */
  reset(): void;
}
