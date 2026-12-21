/**
 * クラウド地図カタログ・バンドル取得モジュール
 *
 * ブラウザ／Bun 両対応の純粋 TypeScript で構成し、外部依存を持たない。
 * テレメトリ送信器（`CloudTelemetrySender` 等）は `./cloudTelemetry.ts` から
 * 再エクスポートし、`@ankred/toolkit-machirun/cloud` の単一窓口を提供する。
 */
import {
  CloudTelemetrySender,
  DEFAULT_TELEMETRY_ENDPOINT_URL,
  DEFAULT_TELEMETRY_PUBKEY_URL,
} from "./cloudTelemetry.js";
import type { CloudTelemetrySenderOptions } from "./cloudTelemetry.js";
import type {
  GeoPoint,
  MapCatalogV1,
  MapCatalogWorldEntry,
  MapFeature,
  MapLayerSource,
  MapManifestV2,
  RoadGraph,
  RouteEndpointOption,
  WorldCoordinateTransform,
} from "./types.js";
export {
  CloudTelemetrySender,
  DEFAULT_TELEMETRY_ENDPOINT_URL,
  DEFAULT_TELEMETRY_PUBKEY_URL,
};
export type { CloudTelemetrySenderOptions };
/** 既定のクラウド地図配信ベース URL */
export declare const DEFAULT_CLOUD_MAP_BASE_URL =
  "https://maps.machirun.ank.red";
/** 既定のクラウド地図カタログ URL */
export declare const DEFAULT_CLOUD_MAP_CATALOG_URL =
  "https://maps.machirun.ank.red/catalog.json";
/** `fetchCloudMapBundle` の取得設定オプション */
export interface FetchCloudMapOptions {
  /** クラウド地図カタログ URL（既定 `DEFAULT_CLOUD_MAP_CATALOG_URL`） */
  readonly catalogUrl?: string;
  /** マニフェスト URL を直接指定する場合に使用（指定時はカタログ取得を省略） */
  readonly manifestUrl?: string;
  /** カタログから選択するワールド ID（既定 `catalog.defaultWorldId`） */
  readonly worldId?: string;
  /** 通信差し替え用 `fetch` 関数（テスト・カスタム認証用、既定 `globalThis.fetch`） */
  readonly fetchFn?: typeof fetch;
  /** リクエスト中断シグナル（省略可） */
  readonly signal?: AbortSignal;
  /** マニフェストに座標変換が含まれない場合の既定値 */
  readonly defaultCoordinateTransform?: WorldCoordinateTransform;
  /** スポット→最寄り道路ノードのスナップ許容距離（メートル、既定 `200`） */
  readonly maxSnapDistanceM?: number;
}
/** クラウドから一括読込・正規化済みの地図バンドル */
export interface CloudMapBundle {
  /** 取得元カタログ（`manifestUrl` 直接指定時は `null`） */
  readonly catalog: MapCatalogV1 | null;
  /** 選択されたワールド定義（`manifestUrl` 直接指定時は `null`） */
  readonly world: MapCatalogWorldEntry | null;
  /** 正規化済みマニフェスト v2 */
  readonly manifest: MapManifestV2;
  /** 適用されたワールド⇔CRS84 座標変換パラメータ */
  readonly coordinateTransform: WorldCoordinateTransform;
  /** CRS84 正規化済みレイヤー一覧 */
  readonly layers: readonly MapLayerSource[];
  /** 検証済みまたは自動構築済みの道路グラフ */
  readonly roadGraph: RoadGraph;
  /** 道路ノード ID が一意化された経路探索用スポット候補一覧 */
  readonly routeEndpoints: readonly RouteEndpointOption[];
  /** 初期表示の中心地理座標 */
  readonly center: GeoPoint;
  /** 初期表示のズームレベル（0 〜 22） */
  readonly zoom: number;
}
/**
 * クラウド地図カタログ JSON を Fail-Closed で検証・正規化する
 *
 * プロトタイプ汚染キー・重複ワールド ID・不正な `manifestUrl`・
 * 未存在の `defaultWorldId` を拒否する。
 *
 * @param raw カタログ JSON 文字列またはオブジェクト
 * @param catalogUrl 相対 `manifestUrl` 解決の基準 URL（省略可）
 * @returns 検証済みの `MapCatalogV1`
 */
export declare function normalizeMapCatalog(
  raw: unknown,
  catalogUrl?: string,
): MapCatalogV1;
/**
 * 名前付き地物を最寄り道路ノードへ対応付け、ID 一意の経路端点候補一覧を生成する
 *
 * カテゴリ優先度は `bus-stop` > `public` > `tourism` > `landmark` > `shop` とし、
 * 同一 `RoadNode.id` に複数地物が重なった場合は最も優先度が高く距離が近い名称を採用する。
 *
 * @param layers 走査対象の地図レイヤー一覧
 * @param roadGraph スナップ先の道路グラフ
 * @param transform 地理座標→ワールド座標変換パラメータ
 * @param maxSnapDistanceM 許容する最大水平距離（メートル、既定 `200`）
 * @returns `id`（= `RoadNode.id`）が一意な `RouteEndpointOption` 配列
 */
export declare function extractNamedRouteEndpoints(
  layers: readonly MapLayerSource[],
  roadGraph: RoadGraph,
  transform: WorldCoordinateTransform,
  maxSnapDistanceM?: number,
): RouteEndpointOption[];
/**
 * 指定地物の代表座標をワールド空間へ変換し、最寄りの道路ノード ID を返す
 *
 * @param feature 対象地物
 * @param roadGraph 探索対象の道路グラフ
 * @param transform 地理座標→ワールド座標変換パラメータ
 * @param maxSnapDistanceM 許容する最大水平距離（メートル、既定 `200`）
 * @returns 最寄り `RoadNode.id`（許容範囲内に存在しない場合は `null`）
 */
export declare function resolveFeatureNearestRoadNodeId(
  feature: MapFeature,
  roadGraph: RoadGraph,
  transform: WorldCoordinateTransform,
  maxSnapDistanceM?: number,
): string | null;
/**
 * クラウド地図カタログ／マニフェスト・全レイヤー・道路グラフを一括取得・正規化する
 *
 * ETag キャッシュが機能するよう `cache: "no-store"` は指定しない。
 * `roadGraphUrl` が未設定または取得・検証に失敗した場合は、`road` / `bus-route`
 * レイヤーから道路グラフを自動構築する。
 *
 * @param options 取得先 URL・対象ワールド・`fetch` 差し替え等のオプション
 * @returns 地図描画・経路探索にそのまま利用できる `CloudMapBundle`
 */
export declare function fetchCloudMapBundle(
  options?: FetchCloudMapOptions,
): Promise<CloudMapBundle>;
