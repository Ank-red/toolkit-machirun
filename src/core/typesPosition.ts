/**
 * 位置サンプル・スナップショット型再エクスポートモジュール
 *
 * 既存 `telemetryTypes.ts` を単一正本として `./types.ts` へ集約する。
 */

export type {
  PositionSample,
  PositionSampleSource,
  PositionSnapshot,
} from "./telemetryTypes.ts";
