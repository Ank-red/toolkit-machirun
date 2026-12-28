/**
 * `@ankred/toolkit-machirun` 共通型定義バレル
 *
 * ドメイン別モジュール（`typesMap.ts` / `typesRouting.ts` / `telemetryTypes.ts`）から
 * 全公開型を再エクスポートし、後方互換性を維持する。
 */

export type {
  CategoryVisualSpec,
  EntranceCandidateProperties,
  GeoBounds,
  GeoPoint,
  GeoPosition,
  LegacyMapLayerEntry,
  LineStringGeometry,
  MapBackgroundConfig,
  MapBasemapEntry,
  MapBasemapKind,
  MapCatalogV1,
  MapCatalogWorldEntry,
  MapDataSourceOption,
  MapFeature,
  MapFeatureCollection,
  MapFeatureHit,
  MapFeatureProperties,
  MapGeometry,
  MapLayerCategory,
  MapLayerManifestEntry,
  MapLayerSource,
  MapManifest,
  MapManifestV1,
  MapManifestV2,
  MapOrientationMode,
  MapSearchResult,
  MapTileManifestEntry,
  MapViewport,
  MultiLineStringGeometry,
  PointGeometry,
  PolygonGeometry,
  ScreenPoint,
  XyzTileRef,
} from "./typesMap.ts";

export type {
  RoadEdge,
  RoadGraph,
  RoadNode,
  RoadStructure,
  RouteEndpointOption,
  RouteGuidanceManeuver,
  RouteGuidanceStep,
  RouteLeg,
  RoutePlan,
  RouteProgress,
  RouteSnapMode,
  TravelMode,
  WorldBounds2D,
  WorldBounds3D,
  WorldCoordinateTransform,
  WorldPoint,
} from "./typesRouting.ts";

export type {
  CloudTelemetryPublicKeyResponse,
  EncryptedTelemetryEnvelope,
  OscBindMode,
  OscListenerRole,
  PlainTelemetryBatchV1,
  PositionSample,
  PositionSampleSource,
  PositionSnapshot,
  SharedOscConfig,
  TelemetryBatchPayload,
  TelemetryBatchSample,
  TelemetryMotionHint,
  TelemetryOwnerRole,
  TelemetryOwnershipStatus,
  TelemetryPublicKeyConfig,
} from "./telemetryTypes.ts";
