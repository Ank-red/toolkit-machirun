/**
 * 生 6DoF カメラポーズ（`/usercamera/Pose`）からの車両／徒歩リアルタイム推定器
 *
 * 間引き・座標丸め前の高頻度（10〜30Hz）ポーズをスライディングウィンドウで評価し、
 * 非ホロノミック拘束（横滑り不在・旋回曲率・慣性加減速）と 6DoF 姿勢応答
 * （ロール・勾配ピッチ・上下微振動）を組み合わせて `motionHint` を算出する。
 */
import type { TelemetryMotionHint } from "./types.js";
/** 評価ウィンドウの保持時間（ミリ秒） */
export declare const DEFAULT_POSE_MOTION_WINDOW_MS = 2500;
/** 評価ウィンドウの最大フレーム保持数（30Hz で約 3.2 秒保持） */
export declare const DEFAULT_POSE_MOTION_MAX_FRAMES = 96;
/** 信号待ち・一時停止時の車両判定維持ヒステリシス時間（ミリ秒） */
export declare const DEFAULT_VEHICLE_HYSTERESIS_MS = 3000;
/** 間引き前の生 6DoF カメラポーズ入力 */
export interface RawCameraPoseInput {
  /** 受信時刻（Unix エポックミリ秒） */
  readonly timestampMs: number;
  /** ワールド X 座標（メートル） */
  readonly x: number;
  /** ワールド Y 座標（メートル） */
  readonly y: number;
  /** ワールド Z 座標（メートル） */
  readonly z: number;
  /** カメラピッチ角 X 回転（度、-180〜180、省略可） */
  readonly rxDeg?: number;
  /** カメラヨー角 Y 回転（度、省略可） */
  readonly ryDeg?: number;
  /** カメラロール角 Z 回転（度、-180〜180、省略可） */
  readonly rzDeg?: number;
}
/** 移動手段推定結果 */
export interface PoseMotionAssessment {
  /** 判定された移動手段ヒント（初期静止時や判定不能時は `undefined`） */
  readonly motionHint?: TelemetryMotionHint;
  /** 車両らしさスコア（0.0〜1.0） */
  readonly vehicleScore: number;
}
/** `CameraPoseMotionDetector` の調整オプション */
export interface CameraPoseMotionDetectorOptions {
  /** スライディングウィンドウ保持時間（ミリ秒、既定 `2_500`） */
  readonly windowMs?: number;
  /** スライディングウィンドウ最大フレーム数（既定 `96`） */
  readonly maxFrames?: number;
  /** 一時停止・徐行時に車両状態を維持するヒステリシス時間（ミリ秒、既定 `3_000`） */
  readonly vehicleHysteresisMs?: number;
}
/**
 * 連続 `/usercamera/Pose` フレームから車両運転／徒歩を推定する軽量ステートフル検出器
 */
export declare class CameraPoseMotionDetector {
  #private;
  constructor(options?: CameraPoseMotionDetectorOptions);
  /**
   * 1 フレーム分の生 6DoF ポーズを投入し、現在の車両／徒歩推定を返す
   */
  pushPose(input: RawCameraPoseInput): PoseMotionAssessment;
  /**
   * 保持バッファおよびヒステリシス状態を破棄する
   */
  reset(): void;
}
