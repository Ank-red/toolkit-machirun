import { describe, expect, test } from "bun:test";
import {
  CloudTelemetrySender,
  extractNamedRouteEndpoints,
  fetchCloudMapBundle,
} from "../src/core/cloud.ts";
import { normalizeMapManifest } from "../src/core/layers.ts";
import {
  decryptTelemetryBatch,
  generateTelemetryKeyPair,
} from "../src/core/telemetry.ts";
import type {
  EncryptedTelemetryEnvelope,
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
      requireEncryption: false,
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
    expect(endpoints).toHaveLength(1);
    expect(endpoints[0]).toMatchObject({
      id: "poi:stops:0",
      label: "平面原点近く",
      category: "bus-stop",
      nodeId: "p0",
      is2D: true,
      point: { x: 50, y: 0, z: 50 },
    });
  });
});
