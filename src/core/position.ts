/**
 * 位置追跡・平滑化モジュール
 *
 * 外部 OSC / 手動 / GPS / シミュレータ由来の座標入力を受け、
 * 指数移動平均（EMA）による速度・進行方位推定と購読通知を提供する。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import { computeHeadingDeg } from "./routing.ts";

// ─── ② 型インポート ─────────────────────────────────────────

import type { PositionSample, PositionSnapshot } from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** 速度 EMA 平滑化の既定係数（0〜1、大きいほど最新値を重視） */
export const DEFAULT_SPEED_SMOOTHING_ALPHA = 0.35;

/** 進行方位 EMA 平滑化の既定係数（0〜1） */
export const DEFAULT_HEADING_SMOOTHING_ALPHA = 0.4;

/** 移動方向から方位を推定する最小速度（メートル/秒） */
export const DEFAULT_MIN_HEADING_SPEED_MPS = 0.25;

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** `PositionTracker` の設定オプション */
export interface PositionTrackerOptions {
  /** 速度 EMA の平滑化係数（0 < alpha <= 1、既定 `0.35`） */
  readonly speedSmoothingAlpha?: number;
  /** 進行方位 EMA の平滑化係数（0 < alpha <= 1、既定 `0.4`） */
  readonly headingSmoothingAlpha?: number;
  /** 移動ベクトルから方位角を推定する最小速度（m/s、既定 `0.25`） */
  readonly minHeadingSpeedMps?: number;
  /** 速度計算を許容する最小経過時間（秒、既定 `0.05`） */
  readonly minDeltaTimeSec?: number;
  /** 速度計算を許容する最大経過時間（秒、既定 `10`） */
  readonly maxDeltaTimeSec?: number;
}

/** 位置更新購読コールバック */
export type PositionListener = (snapshot: PositionSnapshot | null) => void;

// ─── ⑤ 公開クラス ───────────────────────────────────────────

/**
 * 外部座標サンプルを平滑化・配信する軽量トラッカー
 */
export class PositionTracker {
  readonly #speedAlpha: number;
  readonly #headingAlpha: number;
  readonly #minHeadingSpeedMps: number;
  readonly #minDeltaTimeSec: number;
  readonly #maxDeltaTimeSec: number;
  readonly #listeners = new Set<PositionListener>();
  #snapshot: PositionSnapshot | null = null;

  constructor(options: PositionTrackerOptions = {}) {
    this.#speedAlpha = clampAlpha(
      options.speedSmoothingAlpha ?? DEFAULT_SPEED_SMOOTHING_ALPHA,
    );
    this.#headingAlpha = clampAlpha(
      options.headingSmoothingAlpha ?? DEFAULT_HEADING_SMOOTHING_ALPHA,
    );
    this.#minHeadingSpeedMps = Math.max(
      0,
      options.minHeadingSpeedMps ?? DEFAULT_MIN_HEADING_SPEED_MPS,
    );
    this.#minDeltaTimeSec = Math.max(0.001, options.minDeltaTimeSec ?? 0.05);
    this.#maxDeltaTimeSec = Math.max(
      this.#minDeltaTimeSec,
      options.maxDeltaTimeSec ?? 10,
    );
  }

  /**
   * 新しい位置サンプルを投入し、平滑化後の最新スナップショットを返す
   *
   * @param sample 入力位置サンプル
   * @returns 更新後のスナップショット
   * @throws 座標または時刻が有限値でない場合
   */
  pushSample(sample: PositionSample): PositionSnapshot {
    if (
      !Number.isFinite(sample.timestampMs) ||
      !Number.isFinite(sample.x) ||
      !Number.isFinite(sample.y) ||
      !Number.isFinite(sample.z)
    ) {
      throw new Error("位置サンプルに非有限値が含まれています。");
    }

    const prev = this.#snapshot;
    let rawSpeed =
      sample.speedMps !== undefined &&
      Number.isFinite(sample.speedMps) &&
      sample.speedMps >= 0
        ? sample.speedMps
        : undefined;
    let derivedHeading: number | undefined;

    if (prev) {
      const dtSec = (sample.timestampMs - prev.timestampMs) / 1000;
      const dx = sample.x - prev.x;
      const dz = sample.z - prev.z;
      const dist = Math.hypot(dx, dz);

      if (dtSec >= this.#minDeltaTimeSec && dtSec <= this.#maxDeltaTimeSec) {
        const computedSpeed = dist / dtSec;
        if (rawSpeed === undefined) {
          rawSpeed = computedSpeed;
        }
        if (computedSpeed >= this.#minHeadingSpeedMps && dist > 1e-4) {
          derivedHeading = computeHeadingDeg(
            { x: prev.x, y: prev.y, z: prev.z },
            { x: sample.x, y: sample.y, z: sample.z },
          );
        }
      }
    }

    const speedMps =
      rawSpeed === undefined
        ? (prev?.speedMps ?? 0)
        : prev
          ? prev.speedMps + (rawSpeed - prev.speedMps) * this.#speedAlpha
          : rawSpeed;

    const candidateHeading =
      sample.yawDeg !== undefined && Number.isFinite(sample.yawDeg)
        ? normalizeAngleDeg(sample.yawDeg)
        : derivedHeading;

    const yawDeg =
      candidateHeading === undefined
        ? prev?.yawDeg
        : prev?.yawDeg !== undefined
          ? normalizeAngleDeg(
              prev.yawDeg +
                shortestAngleDiffDeg(prev.yawDeg, candidateHeading) *
                  this.#headingAlpha,
            )
          : candidateHeading;

    const next: PositionSnapshot = {
      timestampMs: sample.timestampMs,
      x: sample.x,
      y: sample.y,
      z: sample.z,
      ...(yawDeg !== undefined ? { yawDeg } : {}),
      speedMps: Math.max(0, speedMps),
      source: sample.source,
      sampleCount: (prev?.sampleCount ?? 0) + 1,
    };

    this.#snapshot = next;
    this.#notify();
    return next;
  }

  /**
   * 現在の最新スナップショットを取得する（未受信時は `null`）
   */
  getSnapshot(): PositionSnapshot | null {
    return this.#snapshot;
  }

  /**
   * 位置スナップショット変更の購読を開始する
   *
   * @param listener 通知先コールバック
   * @param emitImmediately 登録直後に現在値を即通知するか（既定 `true`）
   * @returns 購読解除関数
   */
  subscribe(listener: PositionListener, emitImmediately = true): () => void {
    this.#listeners.add(listener);
    if (emitImmediately) {
      listener(this.#snapshot);
    }
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /**
   * 内部スナップショットを破棄し、購読者へ `null` を通知する
   */
  reset(): void {
    this.#snapshot = null;
    this.#notify();
  }

  #notify(): void {
    for (const listener of this.#listeners) {
      listener(this.#snapshot);
    }
  }
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function clampAlpha(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SPEED_SMOOTHING_ALPHA;
  return Math.min(1, Math.max(0.01, value));
}

function normalizeAngleDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function shortestAngleDiffDeg(fromDeg: number, toDeg: number): number {
  return ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
}
