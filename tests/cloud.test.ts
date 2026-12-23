import { describe, expect, test } from "bun:test";
import {
  CloudTelemetrySender,
  extractNamedRouteEndpoints,
  fetchCloudMapBundle,
  normalizeMapCatalog,
  resolveFeatureNearestRoadNodeId,
} from "../src/core/cloud.ts";
import {
  convertWorldGeoJsonToCrs84,
  DEFAULT_WORLD_COORDINATE_TRANSFORM,
  geoToWorld,
  isPlanarWorldGeoJson,
  worldToGeo,
} from "../src/core/geo.ts";
import {
  normalizeMapManifest,
  resolveManifestAssetUrl,
} from "../src/core/layers.ts";
import { buildRoadGraphFromGeoJson } from "../src/core/routing.ts";
import {
  decryptTelemetryBatch,
  generateTelemetryKeyPair,
} from "../src/core/telemetry.ts";
import type {
  EncryptedTelemetryEnvelope,
  MapFeatureCollection,
  MapLayerSource,
  PlainTelemetryBatchV1,
  RoadGraph,
  WorldCoordinateTransform,
} from "../src/core/types.ts";

/** テスト用の汎用座標変換パラメータ */
const SAMPLE_TRANSFORM: WorldCoordinateTransform = Object.freeze({
  originX: 0,
  originZ: 0,
  originY: 0,
  originLon: 135.0,
  originLat: 35.0,
  metersPerDegreeLon: 91_287.7885,
  metersPerDegreeLat: 110_940.0,
  rotationDeg: 0,
  invertZ: false,
});

describe("geo: 汎用変換定数と平面ワールド GeoJSON 正規化", () => {
  test("DEFAULT_WORLD_COORDINATE_TRANSFORM が中立原点で往復変換できる", () => {
    const sample = { x: -512.4, y: 8.5, z: 340.2 };
    const geo = worldToGeo(sample, DEFAULT_WORLD_COORDINATE_TRANSFORM);
    const back = geoToWorld(geo, DEFAULT_WORLD_COORDINATE_TRANSFORM);

    expect(DEFAULT_WORLD_COORDINATE_TRANSFORM.originLon).toBe(0);
    expect(DEFAULT_WORLD_COORDINATE_TRANSFORM.originLat).toBe(0);
    expect(back.x).toBeCloseTo(sample.x, 6);
    expect(back.y).toBeCloseTo(sample.y, 6);
    expect(back.z).toBeCloseTo(sample.z, 6);
  });

  test("isPlanarWorldGeoJson が経緯度範囲外座標を正しく判定する", () => {
    const geoCollection: MapFeatureCollection = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: { type: "Point", coordinates: [135.01, 35.02] },
          properties: {},
        },
      ],
    };
    const planarCollection: MapFeatureCollection = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: { type: "Point", coordinates: [-520, 320, 10] },
          properties: {},
        },
      ],
    };
    expect(isPlanarWorldGeoJson(geoCollection)).toBe(false);
    expect(isPlanarWorldGeoJson(planarCollection)).toBe(true);
  });

  test("convertWorldGeoJsonToCrs84 が既定中立変換および指定変換で全対応ジオメトリを純粋変換する", () => {
    const planar: MapFeatureCollection = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          id: "pt",
          geometry: { type: "Point", coordinates: [0, 0, 15] },
          properties: { name: "原点" },
        },
        {
          type: "Feature",
          id: "ln",
          geometry: {
            type: "LineString",
            coordinates: [
              [0, 0],
              [111.31949, 110.57427],
            ],
          },
          properties: {},
        },
        {
          type: "Feature",
          id: "mln",
          geometry: {
            type: "MultiLineString",
            coordinates: [
              [
                [0, 0],
                [-111.31949, 0],
              ],
            ],
          },
          properties: {},
        },
        {
          type: "Feature",
          id: "pg",
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                [0, 0],
                [111.31949, 0],
                [111.31949, 110.57427],
                [0, 0],
              ],
            ],
          },
          properties: {},
        },
      ],
    };

    const convertedDefault = convertWorldGeoJsonToCrs84(planar);
    expect(convertedDefault.features[0]?.geometry).toEqual({
      type: "Point",
      coordinates: [0, 0, 15],
    });
    const lineGeom = convertedDefault.features[1]?.geometry;
    expect(lineGeom?.type).toBe("LineString");
    if (lineGeom?.type === "LineString") {
      expect(lineGeom.coordinates[1]?.[0]).toBeCloseTo(0.001, 6);
      expect(lineGeom.coordinates[1]?.[1]).toBeCloseTo(0.001, 6);
    }

    const convertedCustom = convertWorldGeoJsonToCrs84(
      planar,
      SAMPLE_TRANSFORM,
    );
    expect(convertedCustom.features[0]?.geometry).toEqual({
      type: "Point",
      coordinates: [135.0, 35.0, 15],
    });

    const origPoint = planar.features[0]?.geometry;
    expect(origPoint?.type).toBe("Point");
    if (origPoint?.type === "Point") {
      expect(origPoint.coordinates).toEqual([0, 0, 15]);
    }
    expect(convertedDefault.features[2]?.geometry.type).toBe("MultiLineString");
    expect(convertedDefault.features[3]?.geometry.type).toBe("Polygon");
  });
});

describe("layers: 相対 URL 解決・マニフェスト拡張・TMS タイル", () => {
  test("resolveManifestAssetUrl が安全な相対 URL のみ解決する", () => {
    expect(
      resolveManifestAssetUrl("https://maps.example.test/layers/road.geojson"),
    ).toBe("https://maps.example.test/layers/road.geojson");
    expect(resolveManifestAssetUrl("/layers/road.geojson")).toBe(
      "/layers/road.geojson",
    );
    expect(
      resolveManifestAssetUrl(
        "./layers/road.geojson",
        "https://maps.example.test/v1/manifest.json",
      ),
    ).toBe("https://maps.example.test/v1/layers/road.geojson");
    expect(
      resolveManifestAssetUrl(
        "../shared/graph.json",
        "https://maps.example.test/worlds/a/manifest.json",
      ),
    ).toBe("https://maps.example.test/worlds/shared/graph.json");
    expect(
      resolveManifestAssetUrl("layers/road.geojson", "/maps/v1/manifest.json"),
    ).toBe("/maps/v1/layers/road.geojson");
    expect(
      resolveManifestAssetUrl("../../escape.geojson", "/maps/manifest.json"),
    ).toBeNull();
    expect(
      resolveManifestAssetUrl(
        "javascript:alert(1)",
        "https://maps.example.test/v1/manifest.json",
      ),
    ).toBeNull();
    expect(
      resolveManifestAssetUrl(
        "layers\\road.geojson",
        "https://maps.example.test/v1/manifest.json",
      ),
    ).toBeNull();
    expect(
      resolveManifestAssetUrl(
        "//evil.example/road.geojson",
        "https://maps.example.test/v1/manifest.json",
      ),
    ).toBeNull();
    expect(
      resolveManifestAssetUrl(
        "layers/road\u0000.geojson",
        "https://maps.example.test/v1/manifest.json",
      ),
    ).toBeNull();
  });

  test("normalizeMapManifest が V1/V2 の相対 URL と {-y} タイルテンプレートを処理する", () => {
    const manifestUrl = "https://maps.example.test/v2/manifest.json";
    const v2 = normalizeMapManifest(
      {
        schemaVersion: 2,
        generatedAt: "2026-01-01T00:00:00Z",
        roadGraphUrl: "./graph.json",
        layers: [
          {
            id: "roads",
            name: "道路",
            category: "road",
            url: "./layers/roads.geojson",
          },
        ],
        tiles: [
          {
            id: "tms",
            name: "TMS タイル",
            tileUrlTemplate: "https://maps.example.test/tiles/{z}/{x}/{-y}.png",
            minZoom: 10,
            maxZoom: 16,
          },
        ],
      },
      { manifestUrl },
    );
    expect(v2.layers[0]?.url).toBe(
      "https://maps.example.test/v2/layers/roads.geojson",
    );
    expect(v2.roadGraphUrl).toBe("https://maps.example.test/v2/graph.json");
    expect(v2.tiles?.[0]?.tileUrlTemplate).toContain("{-y}");

    const v1 = normalizeMapManifest(
      {
        schemaVersion: 1,
        layers: [{ id: "stops", url: "stops.geojson", category: "bus-stop" }],
      },
      { manifestUrl },
    );
    expect(v1.layers[0]?.url).toBe(
      "https://maps.example.test/v2/stops.geojson",
    );
  });
});

describe("routing: 経緯度座標入力時のメートル空間変換", () => {
  test("coordinateTransform 指定時に経緯度 LineString をメートル長へ変換する", () => {
    const startGeo = worldToGeo({ x: 0, y: 0, z: 0 }, SAMPLE_TRANSFORM);
    const endGeo = worldToGeo({ x: 100, y: 0, z: 0 }, SAMPLE_TRANSFORM);
    const graph = buildRoadGraphFromGeoJson(
      [
        {
          layerId: "road",
          collection: {
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                geometry: {
                  type: "LineString",
                  coordinates: [
                    [startGeo.lon, startGeo.lat],
                    [endGeo.lon, endGeo.lat],
                  ],
                },
                properties: { name: "試験道路" },
              },
            ],
          },
        },
      ],
      { coordinateTransform: SAMPLE_TRANSFORM },
    );
    expect(graph.edges.length).toBe(1);
    expect(graph.edges[0]?.lengthM).toBeCloseTo(100, 3);
  });

  test("平面ワールド座標入力時は coordinateTransform 指定でも破壊しない", () => {
    const graph = buildRoadGraphFromGeoJson(
      [
        {
          layerId: "road",
          collection: {
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                geometry: {
                  type: "LineString",
                  coordinates: [
                    [0, 0],
                    [250, 0],
                  ],
                },
                properties: {},
              },
            ],
          },
        },
      ],
      { coordinateTransform: SAMPLE_TRANSFORM },
    );
    expect(graph.edges[0]?.lengthM).toBeCloseTo(250, 3);
  });
});

describe("cloud: カタログ検証・経路端点抽出・バンドル取得", () => {
  test("catalogUrl と manifestUrl が両方未指定の場合はエラーを送出する", async () => {
    await expect(fetchCloudMapBundle({})).rejects.toThrow(
      "catalogUrl または manifestUrl のいずれかを指定してください。",
    );
  });

  test("normalizeMapCatalog が相対 manifestUrl 解決と不正入力拒否を行う", () => {
    const catalog = normalizeMapCatalog(
      {
        schemaVersion: 1,
        generatedAt: "2026-01-01T00:00:00Z",
        defaultWorldId: "sample-city",
        worlds: [
          {
            id: "sample-city",
            name: "サンプル地区",
            manifestUrl: "./sample-city/manifest.json",
            defaultCenter: { lon: 135.0, lat: 35.0 },
            defaultZoom: 15,
          },
        ],
      },
      "https://maps.example.test/catalog.json",
    );
    expect(catalog.worlds[0]?.manifestUrl).toBe(
      "https://maps.example.test/sample-city/manifest.json",
    );

    expect(() =>
      normalizeMapCatalog('{"schemaVersion":1,"__proto__":{"x":1}}'),
    ).toThrow();
    expect(() =>
      normalizeMapCatalog({
        schemaVersion: 1,
        generatedAt: "2026-01-01T00:00:00Z",
        defaultWorldId: "missing",
        worlds: [
          {
            id: "sample-city",
            name: "A",
            manifestUrl: "https://maps.example.test/a.json",
          },
        ],
      }),
    ).toThrow();
    expect(() =>
      normalizeMapCatalog({
        schemaVersion: 1,
        generatedAt: "2026-01-01T00:00:00Z",
        defaultWorldId: "dup",
        worlds: [
          {
            id: "dup",
            name: "A",
            manifestUrl: "https://maps.example.test/a.json",
          },
          {
            id: "dup",
            name: "B",
            manifestUrl: "https://maps.example.test/b.json",
          },
        ],
      }),
    ).toThrow();
  });

  test("extractNamedRouteEndpoints が優先度と距離で重複 RoadNode.id を排除する", () => {
    const graph: RoadGraph = {
      schemaVersion: 1,
      nodes: [
        { id: "n0", x: 0, y: 0, z: 0, layerId: "road" },
        { id: "n1", x: 100, y: 0, z: 0, layerId: "road" },
      ],
      edges: [
        { id: "e0", from: "n0", to: "n1", lengthM: 100, layerId: "road" },
      ],
    };
    const pShop = worldToGeo({ x: 1, y: 0, z: 0 }, SAMPLE_TRANSFORM);
    const pStop = worldToGeo({ x: 20, y: 0, z: 0 }, SAMPLE_TRANSFORM);
    const pFar = worldToGeo({ x: 900, y: 0, z: 0 }, SAMPLE_TRANSFORM);
    const pPublic = worldToGeo({ x: 105, y: 0, z: 0 }, SAMPLE_TRANSFORM);

    const layers: MapLayerSource[] = [
      {
        entry: {
          id: "shop-layer",
          name: "店舗",
          category: "shop",
          url: "/shop.geojson",
        },
        visible: true,
        collection: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: { type: "Point", coordinates: [pShop.lon, pShop.lat] },
              properties: { name: "商店 A" },
            },
            {
              type: "Feature",
              geometry: { type: "Point", coordinates: [pFar.lon, pFar.lat] },
              properties: { name: "遠い商店" },
            },
          ],
        },
      },
      {
        entry: {
          id: "stop-layer",
          name: "停留所",
          category: "bus-stop",
          url: "/stop.geojson",
        },
        visible: true,
        collection: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: { type: "Point", coordinates: [pStop.lon, pStop.lat] },
              properties: { name: "中央停留所" },
            },
          ],
        },
      },
      {
        entry: {
          id: "public-layer",
          name: "公共",
          category: "public",
          url: "/public.geojson",
        },
        visible: true,
        collection: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              id: "f-public",
              geometry: {
                type: "Point",
                coordinates: [pPublic.lon, pPublic.lat],
              },
              properties: { name: "公民館" },
            },
          ],
        },
      },
    ];

    const endpoints = extractNamedRouteEndpoints(
      layers,
      graph,
      SAMPLE_TRANSFORM,
      200,
    );
    expect(endpoints).toEqual([
      { id: "n0", label: "中央停留所", category: "bus-stop" },
      { id: "n1", label: "公民館", category: "public" },
    ]);
    expect(new Set(endpoints.map((e) => e.id)).size).toBe(endpoints.length);
    expect(
      resolveFeatureNearestRoadNodeId(
        layers[2]!.collection.features[0]!,
        graph,
        SAMPLE_TRANSFORM,
      ),
    ).toBe("n1");
  });

  test("fetchCloudMapBundle が平面 GeoJSON 正規化・?v= 自動付与・bustCache 回避を行う", async () => {
    const requestedUrls: string[] = [];
    const requestedCacheModes: Array<RequestCache | undefined> = [];
    const requestedHeaders: Array<HeadersInit | undefined> = [];
    const responses = new Map<string, { status: number; body: unknown }>([
      [
        "https://maps.example.test/catalog.json",
        {
          status: 200,
          body: {
            schemaVersion: 1,
            generatedAt: "2026-01-01T00:00:00Z",
            defaultWorldId: "sample-city",
            worlds: [
              {
                id: "sample-city",
                name: "サンプル地区",
                manifestUrl: "./sample-city/manifest.json",
                defaultZoom: 15,
              },
            ],
          },
        },
      ],
      [
        "https://maps.example.test/sample-city/manifest.json",
        {
          status: 200,
          body: {
            schemaVersion: 2,
            generatedAt: "2026-01-01T00:00:00Z",
            dataVersion: "2026.12.22-r1",
            roadGraphUrl: "./missing-graph.json",
            layers: [
              {
                id: "roads",
                name: "道路",
                category: "road",
                url: "./roads.geojson",
              },
              {
                id: "stops",
                name: "停留所",
                category: "bus-stop",
                url: "./stops.geojson?lang=ja",
              },
            ],
          },
        },
      ],
      [
        "https://maps.example.test/sample-city/roads.geojson",
        {
          status: 200,
          body: {
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                geometry: {
                  type: "LineString",
                  coordinates: [
                    [200, 0],
                    [300, 0],
                  ],
                },
                properties: { name: "大通り" },
              },
            ],
          },
        },
      ],
      [
        "https://maps.example.test/sample-city/stops.geojson",
        {
          status: 200,
          body: {
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                geometry: { type: "Point", coordinates: [200, 0] },
                properties: { name: "西口停留所" },
              },
            ],
          },
        },
      ],
      [
        "https://maps.example.test/sample-city/missing-graph.json",
        { status: 404, body: {} },
      ],
    ]);

    const mockFetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = typeof input === "string" ? input : input.toString();
      requestedUrls.push(url);
      requestedCacheModes.push(init?.cache);
      requestedHeaders.push(init?.headers);
      const parsedUrl = new URL(url);
      const baseKey = `${parsedUrl.origin}${parsedUrl.pathname}`;
      const entry = responses.get(baseKey);
      if (!entry) return new Response("not found", { status: 404 });
      return new Response(JSON.stringify(entry.body), {
        status: entry.status,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const bundle = await fetchCloudMapBundle({
      catalogUrl: "https://maps.example.test/catalog.json",
      defaultCoordinateTransform: SAMPLE_TRANSFORM,
      fetchFn: mockFetch,
    });

    expect(requestedCacheModes.every((mode) => mode !== "no-store")).toBe(true);
    expect(requestedHeaders.every((h) => h === undefined)).toBe(true);
    expect(requestedUrls[0]).toBe("https://maps.example.test/catalog.json");
    expect(requestedUrls[1]).toBe(
      "https://maps.example.test/sample-city/manifest.json",
    );
    expect(requestedUrls.find((u) => u.includes("/roads.geojson"))).toBe(
      "https://maps.example.test/sample-city/roads.geojson?v=2026.12.22-r1",
    );
    expect(requestedUrls.find((u) => u.includes("/stops.geojson"))).toBe(
      "https://maps.example.test/sample-city/stops.geojson?lang=ja&v=2026.12.22-r1",
    );
    expect(requestedUrls.find((u) => u.includes("/missing-graph.json"))).toBe(
      "https://maps.example.test/sample-city/missing-graph.json?v=2026.12.22-r1",
    );
    expect(bundle.world?.id).toBe("sample-city");
    expect(bundle.zoom).toBe(15);
    expect(isPlanarWorldGeoJson(bundle.layers[0]!.collection)).toBe(false);
    expect(bundle.roadGraph.edges.length).toBe(1);
    expect(bundle.roadGraph.edges[0]?.lengthM).toBeCloseTo(100, 3);
    expect(bundle.routeEndpoints.length).toBe(1);
    expect(bundle.routeEndpoints[0]?.label).toBe("西口停留所");

    // bustCache: true 時は全 fetch に no-store と _cb= が付き、カスタムヘッダーなし
    requestedUrls.length = 0;
    requestedCacheModes.length = 0;
    requestedHeaders.length = 0;
    await fetchCloudMapBundle({
      catalogUrl: "https://maps.example.test/catalog.json",
      defaultCoordinateTransform: SAMPLE_TRANSFORM,
      bustCache: true,
      fetchFn: mockFetch,
    });

    expect(requestedUrls.length).toBe(5);
    expect(requestedCacheModes.every((mode) => mode === "no-store")).toBe(true);
    expect(requestedHeaders.every((h) => h === undefined)).toBe(true);
    expect(requestedUrls.every((u) => /[?&]_cb=\d+/.test(u))).toBe(true);
    expect(requestedUrls.find((u) => u.includes("/stops.geojson"))).toContain(
      "?lang=ja&v=2026.12.22-r1&_cb=",
    );
  });
});

describe("cloud: CloudTelemetrySender オプトイン・URL 注入・E2EE／平文分岐", () => {
  test("既定無効ではサンプル記録も通信も行わない", async () => {
    let fetchCount = 0;
    const sender = new CloudTelemetrySender({
      fetchPubKeyFn: async () => {
        fetchCount += 1;
        return null;
      },
      postBatchFn: async () => {
        fetchCount += 1;
      },
    });
    expect(sender.enabled).toBe(false);
    expect(
      sender.recordSample({
        timestampMs: 1_000,
        x: 0,
        y: 0,
        z: 0,
        source: "manual",
      }),
    ).toBe(false);
    expect(await sender.flush()).toBe(false);
    expect(fetchCount).toBe(0);
    sender.dispose();
  });

  test("endpointUrl 未指定かつ postBatchFn 未注入時は送信せず onError を通知する", async () => {
    const errors: unknown[] = [];
    const sender = new CloudTelemetrySender({
      onError: (err) => errors.push(err),
    });
    sender.setEnabled(true);
    sender.recordSample({
      timestampMs: 5_000,
      x: 1,
      y: 0,
      z: 2,
      source: "gps",
    });
    expect(await sender.flush()).toBe(false);
    expect(errors.length).toBe(1);
    sender.dispose();
  });

  test("オプトアウトで未送信バッファを即時破棄する", async () => {
    let posted = 0;
    const sender = new CloudTelemetrySender({
      endpointUrl: "https://telemetry.example.test/v1/telemetry",
      publicKeyUrl: "https://telemetry.example.test/v1/telemetry/public-key",
      fetchPubKeyFn: async () => ({ enabled: true, recipientKey: null }),
      postBatchFn: async () => {
        posted += 1;
      },
    });
    sender.setEnabled(true);
    expect(
      sender.recordSample({
        timestampMs: 10_000,
        x: 10,
        y: 0,
        z: 20,
        source: "gps",
      }),
    ).toBe(true);
    expect(sender.bufferedCount).toBe(1);
    sender.setEnabled(false);
    expect(sender.enabled).toBe(false);
    expect(sender.bufferedCount).toBe(0);
    expect(await sender.flush()).toBe(false);
    expect(posted).toBe(0);
    sender.dispose();
  });

  test("公開鍵あり時は E2EE 封筒、null 時は plain-v1（worldId なし）で送信する", async () => {
    const keyPair = await generateTelemetryKeyPair("k-test-1");
    const sentBodies: string[] = [];

    const e2eeSender = new CloudTelemetrySender({
      endpointUrl: "https://telemetry.example.test/v1/telemetry",
      publicKeyUrl: "https://telemetry.example.test/v1/telemetry/public-key",
      fetchPubKeyFn: async () => ({
        enabled: true,
        recipientKey: keyPair.publicKeyConfig,
      }),
      postBatchFn: async (_url, bodyJson) => {
        sentBodies.push(bodyJson);
      },
    });
    e2eeSender.setEnabled(true);
    e2eeSender.recordSample({
      timestampMs: 60_000,
      x: 10,
      y: 2,
      z: 30,
      source: "osc",
    });
    expect(await e2eeSender.flush()).toBe(true);
    const envelope = JSON.parse(sentBodies[0]!) as EncryptedTelemetryEnvelope;
    const decrypted = await decryptTelemetryBatch(
      envelope,
      keyPair.privateKey,
      "k-test-1",
    );
    expect(decrypted.samples.length).toBe(1);
    e2eeSender.dispose();

    const plainSender = new CloudTelemetrySender({
      endpointUrl: "https://telemetry.example.test/v1/telemetry",
      publicKeyUrl: "https://telemetry.example.test/v1/telemetry/public-key",
      fetchPubKeyFn: async () => ({ enabled: true, recipientKey: null }),
      postBatchFn: async (_url, bodyJson) => {
        sentBodies.push(bodyJson);
      },
    });
    plainSender.setEnabled(true);
    plainSender.recordSample({
      timestampMs: 120_000,
      x: 5,
      y: 0,
      z: 15,
      source: "manual",
    });
    expect(await plainSender.flush()).toBe(true);
    const plain = JSON.parse(sentBodies[1]!) as PlainTelemetryBatchV1;
    expect(plain.schemaVersion).toBe(1);
    expect(plain.mode).toBe("plain-v1");
    expect("worldId" in plain).toBe(false);
    expect(plain.payload.samples.length).toBe(1);
    plainSender.dispose();
  });

  test("サーバー応答 enabled: false の場合は送信せずスキップする", async () => {
    let posted = 0;
    const sender = new CloudTelemetrySender({
      endpointUrl: "https://telemetry.example.test/v1/telemetry",
      publicKeyUrl: "https://telemetry.example.test/v1/telemetry/public-key",
      fetchPubKeyFn: async () => ({ enabled: false, recipientKey: null }),
      postBatchFn: async () => {
        posted += 1;
      },
    });
    sender.setEnabled(true);
    sender.recordSample({
      timestampMs: 180_000,
      x: 1,
      y: 0,
      z: 2,
      source: "simulator",
    });
    expect(await sender.flush()).toBe(false);
    expect(sender.bufferedCount).toBe(1);
    expect(posted).toBe(0);
    sender.dispose();
  });
});

describe("cloud: 道路グラフ検証における structure / isTunnel 保持", () => {
  test("有効な structure と boolean isTunnel を保持し、不正値はドロップする", async () => {
    const manifestUrl = "https://maps.example.test/tunnel/manifest.json";
    const graphUrl = "https://maps.example.test/tunnel/graph.json";
    const roadGraph = {
      schemaVersion: 1,
      nodes: [
        { id: "n0", x: 0, y: 0, z: 0, layerId: "road" },
        { id: "n1", x: 10, y: 0, z: 0, layerId: "road" },
        { id: "n2", x: 20, y: 0, z: 0, layerId: "road" },
        { id: "n3", x: 30, y: 0, z: 0, layerId: "road" },
      ],
      edges: [
        {
          id: "e-surface",
          from: "n0",
          to: "n1",
          lengthM: 10,
          layerId: "road",
          structure: "surface",
          isTunnel: false,
        },
        {
          id: "e-bridge",
          from: "n1",
          to: "n2",
          lengthM: 10,
          layerId: "road",
          structure: "bridge",
        },
        {
          id: "e-tunnel",
          from: "n2",
          to: "n3",
          lengthM: 10,
          layerId: "road",
          structure: "tunnel",
          isTunnel: true,
        },
        {
          id: "e-invalid",
          from: "n0",
          to: "n3",
          lengthM: 30,
          layerId: "road",
          structure: "viaduct",
          isTunnel: "yes",
        },
      ],
    };

    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith(manifestUrl)) {
        return new Response(
          JSON.stringify({
            schemaVersion: 2,
            generatedAt: "2026-01-01T00:00:00Z",
            roadGraphUrl: graphUrl,
            layers: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith(graphUrl)) {
        return new Response(JSON.stringify(roadGraph), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const bundle = await fetchCloudMapBundle({
      manifestUrl,
      fetchFn: mockFetch,
    });
    const byId = new Map(bundle.roadGraph.edges.map((e) => [e.id, e]));
    expect(byId.get("e-surface")?.structure).toBe("surface");
    expect(byId.get("e-surface")?.isTunnel).toBe(false);
    expect(byId.get("e-bridge")?.structure).toBe("bridge");
    expect(byId.get("e-bridge")?.isTunnel).toBeUndefined();
    expect(byId.get("e-tunnel")?.structure).toBe("tunnel");
    expect(byId.get("e-tunnel")?.isTunnel).toBe(true);
    expect(byId.get("e-invalid")?.structure).toBeUndefined();
    expect(byId.get("e-invalid")?.isTunnel).toBeUndefined();
  });

  test("sanitizeRoadEdge 双方向正規化・タイル相対解決・maxZoom クランプ・コレクション単位平面判定", async () => {
    const manifestUrl = "https://maps.example.test/v3/manifest.json";
    const normalized = normalizeMapManifest(
      {
        schemaVersion: 2,
        generatedAt: "2026-01-01T00:00:00Z",
        layers: [],
        tiles: [
          {
            id: "rel-tile",
            name: "相対タイル",
            tileUrlTemplate: "./tiles/{z}/{x}/{-y}.png",
            minZoom: 14,
            maxZoom: 10,
          },
        ],
      },
      { manifestUrl },
    );
    expect(normalized.tiles?.[0]?.tileUrlTemplate).toBe(
      "https://maps.example.test/v3/tiles/{z}/{x}/{-y}.png",
    );
    expect(normalized.tiles?.[0]?.minZoom).toBe(14);
    expect(normalized.tiles?.[0]?.maxZoom).toBe(14);

    // structure: "tunnel" のみ -> isTunnel: true、isTunnel: true のみ -> structure: "tunnel"
    const graphUrl = "https://maps.example.test/v3/graph.json";
    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith(manifestUrl)) {
        return new Response(
          JSON.stringify({
            schemaVersion: 2,
            generatedAt: "2026-01-01T00:00:00Z",
            roadGraphUrl: graphUrl,
            layers: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith(graphUrl)) {
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            nodes: [
              { id: "n0", x: 0, y: 0, z: 0, layerId: "road" },
              { id: "n1", x: 10, y: 0, z: 0, layerId: "road" },
              { id: "n2", x: 20, y: 0, z: 0, layerId: "road" },
            ],
            edges: [
              {
                id: "only-struct",
                from: "n0",
                to: "n1",
                lengthM: 10,
                layerId: "road",
                structure: "tunnel",
              },
              {
                id: "only-flag",
                from: "n1",
                to: "n2",
                lengthM: 10,
                layerId: "road",
                isTunnel: true,
                junction: "roundabout",
              },
              {
                id: "invalid-junction",
                from: "n0",
                to: "n2",
                lengthM: 20,
                layerId: "road",
                junction: "yes",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const bundle = await fetchCloudMapBundle({
      manifestUrl,
      fetchFn: mockFetch,
    });
    const byId = new Map(bundle.roadGraph.edges.map((e) => [e.id, e]));
    expect(byId.get("only-struct")?.isTunnel).toBe(true);
    expect(byId.get("only-flag")?.structure).toBe("tunnel");
    expect(byId.get("only-flag")?.junction).toBe("roundabout");
    expect(byId.get("invalid-junction")?.junction).toBeUndefined();

    // コレクション内に |x| > 180 の点があれば、同コレクションの [50, 50] も平面座標として最寄りノードへ一致
    const planarLayers: MapLayerSource[] = [
      {
        entry: {
          id: "stops",
          name: "停留所",
          category: "bus-stop",
          url: "/stops.geojson",
        },
        visible: true,
        collection: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: { type: "Point", coordinates: [50, 50] },
              properties: { name: "平面原点近く" },
            },
            {
              type: "Feature",
              geometry: { type: "Point", coordinates: [300, 0] },
              properties: { name: "範囲外判定アンカー" },
            },
          ],
        },
      },
    ];
    const planarGraph: RoadGraph = {
      schemaVersion: 1,
      nodes: [{ id: "p0", x: 50, y: 0, z: 50, layerId: "road" }],
      edges: [],
    };
    const endpoints = extractNamedRouteEndpoints(
      planarLayers,
      planarGraph,
      SAMPLE_TRANSFORM,
      20,
    );
    expect(endpoints).toEqual([
      { id: "p0", label: "平面原点近く", category: "bus-stop" },
    ]);
  });
});
