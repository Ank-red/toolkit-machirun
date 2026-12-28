import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { validateMapAssetUrl } from "../src/core/assetUrl.ts";
import {
  CloudTelemetrySender,
  extractNamedRouteEndpoints,
  fetchCloudMapBundle,
  resolveFeatureRouteAnchor,
} from "../src/core/cloud.ts";
import { projectGeoToScreen } from "../src/core/geo.ts";
import { hitTestMapFeatures } from "../src/core/geoHitTest.ts";
import { buildSequentialStopsRoute } from "../src/core/multiStopRoute.ts";
import { CameraPoseMotionDetector } from "../src/core/poseMotionDetector.ts";
import {
  DEFAULT_MAX_POSITION_HISTORY,
  PositionTracker,
} from "../src/core/position.ts";
import {
  buildRoadGraphFromGeoJson,
  evaluateRouteProgress,
  findRoute,
  snapPositionToRoadGraph,
} from "../src/core/routing.ts";
import { resolveStopSequenceWorldPoints } from "../src/core/stopMatching.ts";
import {
  decryptTelemetryBatch,
  generateTelemetryKeyPair,
  TelemetryCollector,
} from "../src/core/telemetry.ts";
import type {
  EncryptedTelemetryEnvelope,
  MapLayerSource,
  MapViewport,
  RoadGraph,
  WorldCoordinateTransform,
} from "../src/core/types.ts";
import { shouldRenderVrMiniMapForState } from "../src/core/vrMiniMapSync.ts";

const TEST_TRANSFORM: WorldCoordinateTransform = Object.freeze({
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

describe("第24次 Stage 1: [A-1]/[A-3] 30Hz 運動学・AutoLevel・徒歩較正暴走抑止", () => {
  test("AutoLevel (rx=0, rz=0) かつ上下微振動ありの低速発進は vehicle、平坦定速歩行は foot と判定する", () => {
    const vehicleDetector = new CameraPoseMotionDetector();
    let lastVeh = vehicleDetector.pushPose({
      timestampMs: 0,
      x: 0,
      y: 0,
      z: 0,
      rxDeg: 0,
      ryDeg: 0,
      rzDeg: 0,
    });
    let z = 0;
    for (let i = 1; i <= 75; i += 1) {
      const speed = 0.7 + (i / 75) * 1.1; // 0.7 -> 1.8 m/s 緩加速
      z += speed * 0.033;
      const bounce = i % 2 === 0 ? 0.025 : -0.025;
      lastVeh = vehicleDetector.pushPose({
        timestampMs: i * 33,
        x: 0,
        y: bounce,
        z,
        rxDeg: 0,
        ryDeg: 0,
        rzDeg: 0,
      });
    }
    expect(lastVeh.motionHint).toBe("vehicle");
    expect(lastVeh.vehicleScore).toBeGreaterThanOrEqual(0.6);

    const walkDetector = new CameraPoseMotionDetector();
    let lastWalk = walkDetector.pushPose({
      timestampMs: 0,
      x: 0,
      y: 0,
      z: 0,
      rxDeg: 0,
      ryDeg: 0,
      rzDeg: 0,
    });
    for (let i = 1; i <= 75; i += 1) {
      lastWalk = walkDetector.pushPose({
        timestampMs: i * 33,
        x: 0,
        y: 0,
        z: i * 0.045, // 約 1.36 m/s 定速・微振動なし
        rxDeg: 0,
        ryDeg: 0,
        rzDeg: 0,
      });
    }
    expect(lastWalk.motionHint).toBe("foot");
  });

  test("30Hz 実時間間隔でも履歴窓が 4 秒相当を保持し、車両中低速(3.0m/s)で較正成立・徒歩横歩き/後退は抑止される", () => {
    expect(DEFAULT_MAX_POSITION_HISTORY).toBeGreaterThanOrEqual(120);

    // 徒歩 1.4 m/s での 90° 横歩き・180° 後退を 10m 行っても較正されない
    const footTracker = new PositionTracker();
    for (let i = 0; i <= 210; i += 1) {
      const snap = footTracker.pushSample({
        timestampMs: i * 33,
        x: i * 0.0462, // 1.4 m/s 東移動
        y: 0,
        z: 0,
        yawDeg: 0, // 北を向いたまま横歩き
        motionHint: "foot",
        source: "osc",
      });
      expect(snap.headingCalibrated).toBe(false);
      expect(snap.headingOffsetDeg).toBeUndefined();
    }

    // 30Hz 車両 3.0 m/s 直進（1.5 秒 = 45 フレーム > 16 で旧実装は不成立だった）
    const vehTracker = new PositionTracker();
    let latest = vehTracker.pushSample({
      timestampMs: 0,
      x: 0,
      y: 0,
      z: 0,
      yawDeg: 180,
      motionHint: "vehicle",
      source: "osc",
    });
    for (let i = 1; i <= 60; i += 1) {
      latest = vehTracker.pushSample({
        timestampMs: i * 33,
        x: 0,
        y: 0,
        z: i * 0.099, // 3.0 m/s 北移動
        yawDeg: 180,
        motionHint: "vehicle",
        source: "osc",
      });
    }
    expect(latest.headingCalibrated).toBe(true);
    expect(latest.headingOffsetDeg).toBeCloseTo(180, 1);
    expect(latest.speedMps).toBeCloseTo(3.0, 1);

    // 30Hz (33ms)・10.0 m/s 車両直進 90 フレームで速度・CoG・較正がすべて成立する
    const fastVehTracker = new PositionTracker();
    let fastLatest = fastVehTracker.pushSample({
      timestampMs: 0,
      x: 0,
      y: 0,
      z: 0,
      yawDeg: 90,
      motionHint: "vehicle",
      source: "osc",
    });
    for (let i = 1; i <= 90; i += 1) {
      fastLatest = fastVehTracker.pushSample({
        timestampMs: i * 33,
        x: i * 0.33, // 10.0 m/s 東移動
        y: 0,
        z: 0,
        yawDeg: 90,
        motionHint: "vehicle",
        source: "osc",
      });
    }
    expect(fastLatest.speedMps).toBeCloseTo(10.0, 1);
    expect(fastLatest.courseOverGroundDeg).toBeCloseTo(90, 1);
    expect(fastLatest.headingCalibrated).toBe(true);

    // 30Hz (33ms)・徒歩 1.4 m/s でも速度が 0 に凍結せず追従する
    const walkSpeedTracker = new PositionTracker();
    let walkLatest = walkSpeedTracker.pushSample({
      timestampMs: 0,
      x: 0,
      y: 0,
      z: 0,
      motionHint: "foot",
      source: "osc",
    });
    for (let i = 1; i <= 45; i += 1) {
      walkLatest = walkSpeedTracker.pushSample({
        timestampMs: i * 33,
        x: 0,
        y: 0,
        z: i * 0.0462, // 1.4 m/s 北移動
        motionHint: "foot",
        source: "osc",
      });
    }
    expect(walkLatest.speedMps).toBeCloseTo(1.4, 1);

    // 単発 5ms (< 20ms) ペアのみではスパイク棄却により速度 0 を維持する
    const spikeTracker = new PositionTracker();
    spikeTracker.pushSample({
      timestampMs: 0,
      x: 0,
      y: 0,
      z: 0,
      source: "osc",
    });
    const spikeNext = spikeTracker.pushSample({
      timestampMs: 5,
      x: 0,
      y: 0,
      z: 10,
      source: "osc",
    });
    expect(spikeNext.speedMps).toBe(0);

    // motionHint 未指定での 3.5 m/s 横移動 (10m) では誤較正されない
    const sprintStrafeTracker = new PositionTracker();
    for (let i = 0; i <= 87; i += 1) {
      const snap = sprintStrafeTracker.pushSample({
        timestampMs: i * 33,
        x: i * 0.1155, // 約 3.5 m/s 東移動
        y: 0,
        z: 0,
        yawDeg: 0,
        source: "osc",
      });
      expect(snap.headingCalibrated).toBe(false);
      expect(snap.headingOffsetDeg).toBeUndefined();
    }

    // motionHint 未指定でも巡航速度 7.0 m/s で 7.0m 直進すると較正成立する
    const cruiseUnknownTracker = new PositionTracker();
    let cruiseLatest = cruiseUnknownTracker.pushSample({
      timestampMs: 0,
      x: 0,
      y: 0,
      z: 0,
      yawDeg: 90,
      source: "osc",
    });
    for (let i = 1; i <= 35; i += 1) {
      cruiseLatest = cruiseUnknownTracker.pushSample({
        timestampMs: i * 33,
        x: 0,
        y: 0,
        z: i * 0.231, // 約 7.0 m/s 北移動
        yawDeg: 90,
        source: "osc",
      });
    }
    expect(cruiseLatest.headingCalibrated).toBe(true);
    expect(cruiseLatest.headingOffsetDeg).toBeCloseTo(270, 1);
  });
});

describe("第24次 Stage 1: [A-2]/[A-4]/[A-5] テレメトリ境界・暗号 Fail-Closed・6DoF 伝播", () => {
  test("validBounds 外サンプルを記録せず境界復帰時のアンカーを切断し、pitch/roll を E2EE 往復保持する", async () => {
    const keys = await generateTelemetryKeyPair("k-stage1");
    const collector = new TelemetryCollector({
      optedIn: true,
      recipientKey: keys.publicKeyConfig,
      minDistanceM: 1,
      validBounds: {
        minX: -100,
        maxX: 100,
        minZ: -100,
        maxZ: 100,
        minY: -10,
        maxY: 200,
      },
    });
    expect(
      collector.recordSample({
        timestampMs: 1_000,
        x: 0,
        y: 1,
        z: 0,
        pitchDeg: 2.34,
        rollDeg: -4.56,
        motionHint: "vehicle",
        source: "osc",
      }),
    ).toBe(true);
    // 水平境界外
    expect(
      collector.recordSample({
        timestampMs: 2_000,
        x: 500,
        y: 1,
        z: 0,
        source: "osc",
      }),
    ).toBe(false);
    // 標高境界外
    expect(
      collector.recordSample({
        timestampMs: 3_000,
        x: 10,
        y: 250,
        z: 0,
        source: "osc",
      }),
    ).toBe(false);
    // 範囲内へ復帰（直前サンプルのアンカーは切断済みのため移動距離 0 でも採用される）
    expect(
      collector.recordSample({
        timestampMs: 4_000,
        x: 0,
        y: 1,
        z: 0,
        pitchDeg: -1.2,
        rollDeg: 3.4,
        motionHint: "foot",
        source: "osc",
      }),
    ).toBe(true);

    const envelope = (await collector.flush()) as EncryptedTelemetryEnvelope;
    const payload = await decryptTelemetryBatch(envelope, keys.privateKey);
    expect(payload.samples).toHaveLength(2);
    expect(payload.samples[0]).toMatchObject({
      pitchDeg: 2.3,
      rollDeg: -4.6,
      motionHint: "vehicle",
    });
    expect(payload.samples[1]).toMatchObject({
      pitchDeg: -1.2,
      rollDeg: 3.4,
      motionHint: "foot",
    });
    expect("worldId" in payload).toBe(false);
  });

  test("CloudTelemetrySender は既定 requireEncryption: true で鍵未取得時に平文送信しない", async () => {
    const errors: unknown[] = [];
    const posted: string[] = [];
    const keys = await generateTelemetryKeyPair("k-fail-closed");
    let returnKey = false;

    const sender = new CloudTelemetrySender({
      endpointUrl: "https://telemetry.example.test/v1/telemetry",
      publicKeyUrl: "https://telemetry.example.test/v1/telemetry/public-key",
      fetchPubKeyFn: async () => ({
        enabled: true,
        recipientKey: returnKey ? keys.publicKeyConfig : null,
      }),
      postBatchFn: async (_url, body) => {
        posted.push(body);
      },
      onError: (err) => errors.push(err),
    });
    sender.setEnabled(true);
    sender.recordSample({
      timestampMs: 60_000,
      x: 0,
      y: 0,
      z: 0,
      source: "osc",
    });

    expect(await sender.flush()).toBe(false);
    expect(posted).toHaveLength(0);
    expect(sender.bufferedCount).toBe(1);
    expect(errors).toHaveLength(1);

    returnKey = true;
    expect(await sender.flush()).toBe(true);
    expect(posted).toHaveLength(1);
    const parsed = JSON.parse(posted[0]!) as EncryptedTelemetryEnvelope;
    expect(parsed.algorithm).toBe("ECDH-P256-HKDF-SHA256-AES-256-GCM");
    sender.dispose();
  });
});

describe("第24次 Stage 1: [B-1]/[B-2]/[B-3]/[B-4] エッジ投影・スナップ分離・平面混在・カリング", () => {
  test("600m 長大エッジ中間沿道施設・同一交差点 4 店舗・トンネル直上地上吸着をすべて満たす", () => {
    const graph: RoadGraph = {
      schemaVersion: 1,
      nodes: [
        { id: "a", x: 0, y: 0, z: 0, layerId: "road" },
        { id: "b", x: 600, y: 0, z: 0, layerId: "road" },
        { id: "ta", x: 0, y: -8, z: 0, layerId: "road" },
        { id: "tb", x: 600, y: -8, z: 0, layerId: "road" },
      ],
      edges: [
        {
          id: "surface-long",
          from: "a",
          to: "b",
          lengthM: 600,
          layerId: "road",
          points: [
            { x: 0, y: 0, z: 0 },
            { x: 600, y: 0, z: 0 },
          ],
        },
        {
          id: "tunnel-under",
          from: "ta",
          to: "tb",
          lengthM: 600,
          layerId: "road",
          structure: "tunnel",
          isTunnel: true,
          points: [
            { x: 0, y: -8, z: 0 },
            { x: 600, y: -8, z: 0 },
          ],
        },
      ],
    };

    const layers: MapLayerSource[] = [
      {
        entry: {
          id: "shops",
          name: "店舗",
          category: "shop",
          url: "/s.geojson",
        },
        visible: true,
        collection: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              id: "mid",
              geometry: { type: "Point", coordinates: [300, 15] },
              properties: { name: "中間沿道カフェ" },
            },
            {
              type: "Feature",
              id: "c1",
              geometry: { type: "Point", coordinates: [5, 3] },
              properties: { name: "店1" },
            },
            {
              type: "Feature",
              id: "c2",
              geometry: { type: "Point", coordinates: [6, 4] },
              properties: { name: "店2" },
            },
            {
              type: "Feature",
              id: "c3",
              geometry: { type: "Point", coordinates: [7, 5] },
              properties: { name: "店3" },
            },
            {
              type: "Feature",
              id: "c4",
              geometry: { type: "Point", coordinates: [8, 6] },
              properties: { name: "店4" },
            },
            {
              type: "Feature",
              id: "anchor",
              geometry: { type: "Point", coordinates: [1000, 0] },
              properties: { name: "範囲外" },
            },
          ],
        },
      },
    ];

    const eps = extractNamedRouteEndpoints(layers, graph, TEST_TRANSFORM, 200);
    expect(eps.map((e) => e.label)).toEqual([
      "中間沿道カフェ",
      "店1",
      "店2",
      "店3",
      "店4",
    ]);
    const mid = eps.find((e) => e.label === "中間沿道カフェ")!;
    expect(mid.point?.x).toBeCloseTo(300, 3);
    expect(mid.point?.y).toBeCloseTo(0, 3);

    const anchor = resolveFeatureRouteAnchor(
      layers[0]!.collection.features[0]!,
      graph,
      TEST_TRANSFORM,
      { isPlanar: true },
    );
    expect(anchor?.edgeId).toBe("surface-long");
  });

  test("2d-surface 山間部救済・3d-strict 高架下分離・inTunnelHint と RouteProgress.isTunnel が動作する", () => {
    const graph: RoadGraph = {
      schemaVersion: 1,
      nodes: [
        { id: "m0", x: 0, y: 180, z: 0, layerId: "road" },
        { id: "m1", x: 100, y: 180, z: 0, layerId: "road" },
        { id: "g0", x: 200, y: 2, z: 0, layerId: "road" },
        { id: "g1", x: 300, y: 2, z: 0, layerId: "road" },
        { id: "v0", x: 200, y: 12, z: 0, layerId: "road" },
        { id: "v1", x: 300, y: 12, z: 0, layerId: "road" },
      ],
      edges: [
        {
          id: "mountain",
          from: "m0",
          to: "m1",
          lengthM: 100,
          layerId: "road",
        },
        { id: "ground", from: "g0", to: "g1", lengthM: 100, layerId: "road" },
        {
          id: "viaduct",
          from: "v0",
          to: "v1",
          lengthM: 100,
          layerId: "road",
          structure: "bridge",
        },
        {
          id: "tunnel",
          from: "g0",
          to: "g1",
          lengthM: 100,
          layerId: "road",
          structure: "tunnel",
          isTunnel: true,
        },
      ],
    };

    const mountainSnap = snapPositionToRoadGraph({ x: 50, y: 0, z: 0 }, graph, {
      snapMode: "2d-surface",
    });
    expect(mountainSnap?.edgeId).toBe("mountain");

    const groundSnap = snapPositionToRoadGraph(
      { x: 250, y: 2.2, z: 0 },
      graph,
      { snapMode: "3d-strict", isTunnelHint: false },
    );
    expect(groundSnap?.edgeId).toBe("ground");

    const route = findRoute(
      graph,
      { x: 205, y: 2, z: 0 },
      { x: 295, y: 2, z: 0 },
      {
        startSnapMode: "3d-strict",
        goalSnapMode: "2d-surface",
        currentInTunnelHint: true,
      },
    );
    expect(route).not.toBeNull();
    const prog = evaluateRouteProgress({ x: 250, y: 2, z: 0 }, route!, {
      isTunnel: true,
    });
    expect(prog.isTunnel).toBe(true);
  });

  test("平面ワールドレイヤーと CRS84 レイヤー混在時に roadGraph / stopMatching 双方がレイヤー単位変換する", () => {
    const crsStart = { lon: 135.0, lat: 35.0 };
    const crsEnd = {
      lon: 135.0 + 50 / TEST_TRANSFORM.metersPerDegreeLon,
      lat: 35.0,
    };
    const graph = buildRoadGraphFromGeoJson(
      [
        {
          layerId: "planar",
          collection: {
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                geometry: {
                  type: "LineString",
                  coordinates: [
                    [200, 0, 0],
                    [250, 0, 0],
                  ],
                },
                properties: {},
              },
            ],
          },
        },
        {
          layerId: "crs",
          collection: {
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                geometry: {
                  type: "LineString",
                  coordinates: [
                    [crsStart.lon, crsStart.lat, 0],
                    [crsEnd.lon, crsEnd.lat, 0],
                  ],
                },
                properties: {},
              },
            ],
          },
        },
      ],
      { coordinateTransform: TEST_TRANSFORM },
    );
    expect(graph.edges.every((e) => Math.abs(e.lengthM - 50) < 0.1)).toBe(true);

    const resolved = resolveStopSequenceWorldPoints(
      [{ id: "s1", name: "駅前停留所" }],
      [
        {
          entry: {
            id: "planar-poi",
            name: "平面",
            category: "landmark",
            url: "/p.geojson",
          },
          visible: true,
          collection: {
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                geometry: { type: "Point", coordinates: [300, 400] },
                properties: { name: "遠い施設" },
              },
            ],
          },
        },
        {
          entry: {
            id: "crs-stop",
            name: "停留所",
            category: "bus-stop",
            url: "/b.geojson",
          },
          visible: true,
          collection: {
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                geometry: {
                  type: "Point",
                  coordinates: [crsEnd.lon, crsEnd.lat],
                },
                properties: { name: "駅前停留所" },
              },
            ],
          },
        },
      ],
      TEST_TRANSFORM,
    );
    expect(resolved[0]?.point?.x).toBeCloseTo(50, 2);
  });

  test("geoHitTest は z<14.5 で未選択 footway を無視し、validateRoadGraph は単発縮退エッジを除外する", async () => {
    const footFeature = {
      type: "Feature" as const,
      id: "fw-1",
      geometry: {
        type: "LineString" as const,
        coordinates: [[135.0, 35.0] as const, [135.002, 35.0] as const],
      },
      properties: { roadClass: "footway", name: "裏路地" },
    };
    const layers: MapLayerSource[] = [
      {
        entry: {
          id: "roads",
          name: "道路",
          category: "road",
          url: "/r.geojson",
        },
        visible: true,
        collection: { type: "FeatureCollection", features: [footFeature] },
      },
    ];
    const lowVp: MapViewport = {
      center: { lon: 135.001, lat: 35.0 },
      zoom: 13.5,
      widthPx: 600,
      heightPx: 400,
    };
    const pt = projectGeoToScreen({ lon: 135.001, lat: 35.0 }, lowVp);
    expect(hitTestMapFeatures(pt, layers, lowVp)).toBeNull();
    expect(
      hitTestMapFeatures(pt, layers, lowVp, { selectedFeature: footFeature }),
    ).not.toBeNull();
    expect(
      hitTestMapFeatures(pt, layers, { ...lowVp, zoom: 15.0 }),
    ).not.toBeNull();

    const bundle = await fetchCloudMapBundle({
      manifestUrl: "https://maps.example.test/manifest.json",
      fetchFn: (async (url: string | URL | Request) => {
        const u = String(url);
        if (u.includes("manifest.json")) {
          return new Response(
            JSON.stringify({
              schemaVersion: 2,
              generatedAt: "2026-01-01T00:00:00Z",
              layers: [],
              roadGraphUrl: "./graph.json",
            }),
          );
        }
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            nodes: [
              { id: "n0", x: 0, y: 0, z: 0, layerId: "road" },
              { id: "n1", x: 10, y: 0, z: 0, layerId: "road" },
            ],
            edges: [
              {
                id: "bad-len",
                from: "n0",
                to: "n1",
                lengthM: 0,
                layerId: "road",
              },
              {
                id: "bad-ref",
                from: "n0",
                to: "missing",
                lengthM: 5,
                layerId: "road",
              },
              { id: "ok", from: "n0", to: "n1", lengthM: 10, layerId: "road" },
            ],
          }),
        );
      }) as typeof fetch,
    });
    expect(bundle.roadGraph.edges.map((e) => e.id)).toEqual(["ok"]);
  });
});

describe("第24次 Stage 1: [B-6] Svelte Props 単一正本 .d.ts 出力検証", () => {
  test("dist/svelte.d.ts と dist/components/*.svelte.d.ts が svelteComponentProps.js を参照する", () => {
    const rootDir = path.resolve(import.meta.dir, "..");
    const svelteDts = readFileSync(
      path.join(rootDir, "dist", "svelte.d.ts"),
      "utf8",
    );
    expect(svelteDts).toContain("./core/svelteComponentProps.js");
    for (const name of [
      "MapCanvas",
      "MapLayerPanel",
      "MapFeatureSheet",
      "MapRoutePanel",
    ]) {
      const compDts = readFileSync(
        path.join(rootDir, "dist", "components", `${name}.svelte.d.ts`),
        "utf8",
      );
      expect(compDts).toContain("../core/svelteComponentProps.js");
    }
  });

  test("URL 認証情報拒否・非アクティブピア描画抑止・合成ルートのトンネル属性直接保持が動作する", () => {
    expect(validateMapAssetUrl("https://user:pass@example.com/a.geojson")).toBe(
      null,
    );
    expect(validateMapAssetUrl("https://user@example.com/a.geojson")).toBe(
      null,
    );
    expect(validateMapAssetUrl("https://example.com/a.geojson")).toBe(
      "https://example.com/a.geojson",
    );

    expect(
      shouldRenderVrMiniMapForState({
        previewVisible: false,
        placement: "wrist",
        status: {
          running: true,
          steamvrConnected: true,
          visible: true,
          isActivePeer: false,
        },
      }),
    ).toBe(false);
    expect(
      shouldRenderVrMiniMapForState({
        previewVisible: false,
        placement: "headLocked",
        status: {
          running: true,
          steamvrConnected: true,
          visible: false,
          isActivePeer: false,
        },
      }),
    ).toBe(true);

    const tunnelGraph: RoadGraph = {
      schemaVersion: 1,
      nodes: [
        { id: "n0", x: 0, y: 0, z: 0, layerId: "road" },
        { id: "n1", x: 100, y: 0, z: 0, layerId: "road" },
      ],
      edges: [
        {
          id: "e-tunnel",
          from: "n0",
          to: "n1",
          lengthM: 100,
          layerId: "road",
          structure: "tunnel",
          isTunnel: true,
        },
      ],
    };
    const seq = buildSequentialStopsRoute(tunnelGraph, [
      {
        index: 0,
        name: "始発",
        normalizedName: "始発",
        point: { x: 0, y: 0, z: 0 },
        matchSource: "location-world",
      },
      {
        index: 1,
        name: "終点",
        normalizedName: "終点",
        point: { x: 100, y: 0, z: 0 },
        matchSource: "location-world",
      },
    ]);
    // 構造コピー（Proxy スナップショット相当）で WeakMap 参照が切れてもトンネル区間判定が維持される
    const clonedPlan = structuredClone(seq.fullRoute!);
    const progress = evaluateRouteProgress({ x: 50, y: 0, z: 0 }, clonedPlan);
    expect(progress.isTunnel).toBe(true);
    expect(progress.edgeId).toBe("e-tunnel");
  });
});
