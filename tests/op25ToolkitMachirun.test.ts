import { describe, expect, test } from "bun:test";
import { CloudTelemetrySender } from "../src/core/cloud.ts";
import { AutoRerouteMonitor } from "../src/core/navigationMonitor.ts";
import { CameraPoseMotionDetector } from "../src/core/poseMotionDetector.ts";
import { PositionTracker } from "../src/core/position.ts";
import { buildRoadGraphFromGeoJson } from "../src/core/roadGraph.ts";
import {
  evaluateRouteProgress,
  findRoute,
  snapPositionToRoadGraph,
} from "../src/core/routing.ts";
import { generateTelemetryKeyPair } from "../src/core/telemetry.ts";
import {
  createVrMiniMapRenderSnapshot,
  createMiniMapStreamer,
  shouldRerenderVrMiniMap,
} from "../src/core/vrMiniMapSync.ts";
import type {
  MapLayerSource,
  RoadGraph,
  RoutePlan,
  WorldCoordinateTransform,
} from "../src/core/types.ts";

const TEST_TRANSFORM: WorldCoordinateTransform = {
  originX: 0,
  originZ: 0,
  originY: 0,
  originLon: 135.0,
  originLat: 35.0,
  metersPerDegreeLon: 91_287.7885,
  metersPerDegreeLat: 110_940.0,
  rotationDeg: 0,
  invertZ: false,
};

describe("第25次 Stage 3: [MCR-1] 走行誤判定根治・テレポート耐性・逆学習防止・NTP 逆行クランプ", () => {
  test("4.0 m/s の平坦直進走行は vehicle へ誤判定されず foot を維持する", () => {
    const detector = new CameraPoseMotionDetector();
    let result = detector.pushPose({
      timestampMs: 0,
      x: 0,
      y: 0,
      z: 0,
      rxDeg: 0,
      ryDeg: 0,
      rzDeg: 0,
    });
    for (let i = 1; i <= 60; i += 1) {
      result = detector.pushPose({
        timestampMs: i * 33,
        x: 0,
        y: 0,
        z: i * 0.132, // 約 4.0 m/s
        rxDeg: 0,
        ryDeg: 0,
        rzDeg: 0,
      });
    }
    expect(result.motionHint).toBe("foot");
    expect(result.vehicleScore).toBeLessThan(0.6);
  });

  test("NTP 微小時刻逆行(500ms)では履歴を破棄せず維持する", () => {
    const detector = new CameraPoseMotionDetector();
    for (let i = 0; i <= 10; i += 1) {
      detector.pushPose({
        timestampMs: 10_000 + i * 33,
        x: 0,
        y: 0,
        z: i * 0.3,
      });
    }
    // 500ms 逆行しても履歴が消えず高速巡航判定が維持される
    const afterRollback = detector.pushPose({
      timestampMs: 9_900,
      x: 0,
      y: 0,
      z: 3.3,
    });
    expect(afterRollback.motionHint).toBe("vehicle");
  });

  test("200m テレポート後の静止・180° 後ろ向き走行で較正済み方位が破壊されない", () => {
    const tracker = new PositionTracker();
    // 1. まず北向き 10 m/s で較正（headingOffsetDeg = 0°）
    for (let i = 0; i <= 40; i += 1) {
      tracker.pushSample({
        timestampMs: i * 33,
        x: 0,
        y: 0,
        z: i * 0.33,
        yawDeg: 0,
        motionHint: "vehicle",
        source: "osc",
      });
    }
    const calibrated = tracker.getSnapshot()!;
    expect(calibrated.headingCalibrated).toBe(true);
    expect(calibrated.headingOffsetDeg).toBeCloseTo(0, 1);

    // 2. 200m テレポート直後の速度が跳ね上がらず、方位オフセットも維持される
    const afterTp = tracker.pushSample({
      timestampMs: 41 * 33,
      x: 200,
      y: 0,
      z: 200,
      yawDeg: 0,
      motionHint: "vehicle",
      source: "osc",
    });
    expect(afterTp.speedMps).toBe(0);
    expect(afterTp.headingOffsetDeg).toBeCloseTo(0, 1);

    // 3. 較正済み状態でカメラを 180° 後ろ向きにしたまま直進しても逆学習しない
    for (let i = 1; i <= 45; i += 1) {
      tracker.pushSample({
        timestampMs: 41 * 33 + i * 33,
        x: 200,
        y: 0,
        z: 200 + i * 0.33,
        yawDeg: 180,
        motionHint: "vehicle",
        source: "osc",
      });
    }
    expect(tracker.getSnapshot()?.headingOffsetDeg).toBeCloseTo(0, 1);
  });
});

describe("第25次 Stage 3: [MCR-2] テレメトリ世代管理・lastSeq 整合・毒バッチ隔離", () => {
  test("送信中に OFF -> ON した際、破棄済み旧データが送信・新サンプル誤削除されない", async () => {
    const keys = await generateTelemetryKeyPair("k-op25");
    const postGate: { resolve: (() => void) | null } = { resolve: null };
    const posted: string[] = [];

    const sender = new CloudTelemetrySender({
      endpointUrl: "https://telemetry.example.test/v1/telemetry",
      publicKeyUrl: "https://telemetry.example.test/v1/telemetry/public-key",
      autoFlush: false,
      fetchPubKeyFn: async () => ({
        enabled: true,
        recipientKey: keys.publicKeyConfig,
      }),
      postBatchFn: async (_url, body) => {
        posted.push(body);
        if (posted.length === 1) {
          await new Promise<void>((resolve) => {
            postGate.resolve = resolve;
          });
        }
      },
    });

    sender.setEnabled(true);
    sender.recordSample({
      timestampMs: 60_000,
      x: 0,
      y: 0,
      z: 0,
      source: "osc",
    });

    const flushPromise = sender.flushWithStatus();
    await new Promise((r) => setTimeout(r, 10));

    // 送信中に OFF -> ON して新サンプルを記録
    sender.setEnabled(false);
    sender.setEnabled(true);
    sender.recordSample({
      timestampMs: 120_000,
      x: 10,
      y: 0,
      z: 10,
      source: "osc",
    });
    expect(sender.bufferedCount).toBe(1);

    postGate.resolve?.();
    const res = await flushPromise;
    expect(res.status).toBe("disabled");
    // 旧リクエスト完了で新サンプルが消されていないこと
    expect(sender.bufferedCount).toBe(1);
    sender.dispose();
  });

  test("HTTP 400 毒バッチを隔離破棄して後続キューの詰まりを防ぐ", async () => {
    const keys = await generateTelemetryKeyPair("k-poison");
    let call = 0;
    const sender = new CloudTelemetrySender({
      endpointUrl: "https://telemetry.example.test/v1/telemetry",
      publicKeyUrl: "https://telemetry.example.test/v1/telemetry/public-key",
      autoFlush: false,
      fetchPubKeyFn: async () => ({
        enabled: true,
        recipientKey: keys.publicKeyConfig,
      }),
      postBatchFn: async () => {
        call += 1;
        if (call === 1) {
          throw Object.assign(new Error("Bad Request"), { status: 400 });
        }
      },
    });

    sender.setEnabled(true);
    sender.recordSample({
      timestampMs: 60_000,
      x: 0,
      y: 0,
      z: 0,
      source: "osc",
    });
    sender.recordSample({
      timestampMs: 120_000,
      x: 50,
      y: 0,
      z: 0,
      source: "osc",
    });

    const res = await sender.flushWithStatus();
    expect(res.status).toBe("sent");
    expect(res.rejectedBatches).toBe(1);
    expect(res.sentBatches).toBe(1);
    expect(sender.bufferedCount).toBe(0);
    sender.dispose();
  });
});

describe("第25次 Stage 3: [MCR-3] トンネル連続進行・幹線優先・3d-strict 遮断・時間基準逸脱", () => {
  test("平坦地上から 200m トンネルへ進入する連続評価で自己ロック逸脱が一度も発生しない", () => {
    const graph: RoadGraph = {
      schemaVersion: 1,
      nodes: [
        { id: "n0", x: 0, y: 0, z: 0, layerId: "road" },
        { id: "n1", x: 0, y: 0, z: 100, layerId: "road" },
        { id: "n2", x: 0, y: 0, z: 300, layerId: "road" },
      ],
      edges: [
        {
          id: "e_surface",
          from: "n0",
          to: "n1",
          lengthM: 100,
          layerId: "road",
        },
        {
          id: "e_tunnel",
          from: "n1",
          to: "n2",
          lengthM: 200,
          layerId: "road",
          structure: "tunnel",
          isTunnel: true,
        },
      ],
    };

    const plan = findRoute(graph, "n0", "n2", { mode: "driving" })!;
    expect(plan).not.toBeNull();
    let prev = null;
    for (let z = 0; z <= 300; z += 10) {
      const prog = evaluateRouteProgress({ x: 0, y: 0, z }, plan, {
        previousProgress: prev,
        isTunnel: prev?.isTunnel,
      });
      expect(prog.deviationM).toBeLessThan(0.1);
      expect(prog.isOffRoute).toBe(false);
      if (z >= 110) {
        expect(prog.isTunnel).toBe(true);
      }
      prev = prog;
    }
  });

  test("幹線優先 (12.5 m/s vs 10.0 m/s) および 3d-strict 無制限フォールバック拒否が機能する", () => {
    const graph: RoadGraph = {
      schemaVersion: 1,
      nodes: [
        { id: "s", x: 0, y: 0, z: 0, layerId: "road" },
        { id: "m_street", x: 55, y: 0, z: 10, layerId: "road" },
        { id: "m_art", x: 55, y: 0, z: -30, layerId: "road" },
        { id: "g", x: 110, y: 0, z: 0, layerId: "road" },
      ],
      edges: [
        {
          id: "st1",
          from: "s",
          to: "m_street",
          lengthM: 56,
          layerId: "road",
          roadClass: "street",
        },
        {
          id: "st2",
          from: "m_street",
          to: "g",
          lengthM: 56,
          layerId: "road",
          roadClass: "street",
        },
        {
          id: "ar1",
          from: "s",
          to: "m_art",
          lengthM: 60,
          layerId: "road",
          roadClass: "arterial",
        },
        {
          id: "ar2",
          from: "m_art",
          to: "g",
          lengthM: 60,
          layerId: "road",
          roadClass: "arterial",
        },
      ],
    };

    const route = findRoute(graph, "s", "g", { mode: "driving" })!;
    expect(route.edgeIds).toEqual(["ar1", "ar2"]);

    // 3d-strict で標高が大きく離れている場合は null を返す（無制限フォールバックしない）
    expect(
      findRoute(graph, { x: 0, y: 50, z: 0 }, "g", {
        mode: "driving",
        startSnapMode: "3d-strict",
      }),
    ).toBeNull();
    expect(
      snapPositionToRoadGraph({ x: 0, y: 50, z: 0 }, graph, {
        snapMode: "3d-strict",
      }),
    ).toBeNull();
    // 交通機関ルート不在時は allowTransitWalkFallback: false で null を返す
    expect(
      findRoute(graph, "s", "g", {
        mode: "transit",
        allowTransitWalkFallback: false,
      }),
    ).toBeNull();
  });

  test("AutoRerouteMonitor は 30Hz 高頻度更新でも 2.5s 未満では発火せずクールダウン中に蓄積しない", () => {
    const monitor = new AutoRerouteMonitor();
    const offRoute = {
      snappedPoint: { x: 0, y: 0, z: 0 },
      edgeId: "e1",
      distanceAlongRouteM: 0,
      remainingDistanceM: 100,
      nextStepIndex: 0,
      distanceToNextStepM: 100,
      deviationM: 40,
      isOffRoute: true,
      isArrived: false,
    };
    // 0.1 秒間の 30Hz サンプル（4 回）では未発火
    for (let i = 0; i < 4; i += 1) {
      expect(monitor.evaluate(offRoute, i * 33, true)).toBe(false);
    }
    // 2.6 秒経過時点で発火
    expect(monitor.evaluate(offRoute, 2_600, true)).toBe(true);
    // クールダウン中の 10 秒間はカウント蓄積せず、明け直後に誤発火しない
    expect(monitor.evaluate(offRoute, 12_000, true)).toBe(false);
    expect(monitor.consecutiveCount).toBe(0);
    expect(monitor.evaluate(offRoute, 12_601, true)).toBe(false);
  });

  test("往復路でも previousProgress により進捗が終盤へジャンプしない", () => {
    const plan: RoutePlan = {
      points: [
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: 200 },
        { x: 2, y: 0, z: 200 },
        { x: 2, y: 0, z: 0 },
      ],
      nodeIds: ["a", "b", "c", "d"],
      edgeIds: ["e1", "e2", "e3"],
      totalDistanceM: 402,
      steps: [],
    };
    const prev = evaluateRouteProgress({ x: 0.9, y: 0, z: 20 }, plan);
    const next = evaluateRouteProgress({ x: 1.5, y: 0, z: 25 }, plan, {
      previousProgress: prev,
    });
    expect(next.distanceAlongRouteM).toBeLessThan(100);
  });
});

describe("第25次 Stage 3: [MCR-4] ミニマップ参照ID変更検知と最新1件コアレシング", () => {
  test("地物件数が同一のデータ差し替えでも再描画を検知し、高速送信を最新1件へ合流する", async () => {
    const mkLayers = (id: string): MapLayerSource[] => [
      {
        entry: { id: "poi", name: "施設", category: "shop", url: "/p.geojson" },
        visible: true,
        collection: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              id,
              geometry: { type: "Point", coordinates: [135.0, 35.0] },
              properties: { name: id },
            },
          ],
        },
      },
    ];

    const baseInput = {
      placement: "wrist" as const,
      orientationMode: "north-up" as const,
      size: { widthPx: 464, heightPx: 471 },
      transform: TEST_TRANSFORM,
      routePlan: null,
      routeProgress: null,
      currentPosition: null,
      mapCenter: { lon: 135.0, lat: 35.0 },
    };

    const snap1 = createVrMiniMapRenderSnapshot({
      ...baseInput,
      layers: mkLayers("a"),
    });
    const snap2 = createVrMiniMapRenderSnapshot({
      ...baseInput,
      layers: mkLayers("b"),
    });
    expect(shouldRerenderVrMiniMap(snap1, snap2)).toBe(true);

    const sent: number[] = [];
    const firstGate: { release: (() => void) | null } = { release: null };
    const streamer = createMiniMapStreamer<number>({
      minIntervalMs: 0,
      send: async (val) => {
        sent.push(val);
        if (val === 1) {
          await new Promise<void>((r) => {
            firstGate.release = r;
          });
        }
      },
    });
    streamer.enqueue(1);
    streamer.enqueue(2);
    streamer.enqueue(3);
    streamer.enqueue(4);
    await new Promise((r) => setTimeout(r, 10));
    firstGate.release?.();
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toEqual([1, 4]);
  });

  test("中間頂点近傍での T 字スナップ分割時に後続エッジ先頭へ未スナップ元頂点の折れ返しが残らない", () => {
    const graph = buildRoadGraphFromGeoJson([
      {
        layerId: "roads",
        collection: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              id: "main",
              geometry: {
                type: "LineString",
                coordinates: [
                  [0, 0, 0],
                  [50, 0, 0],
                  [100, 0, 0],
                ],
              },
              properties: {},
            },
            {
              type: "Feature",
              id: "branch",
              geometry: {
                type: "LineString",
                coordinates: [
                  [50.4, 0.6, 0],
                  [50.4, 40, 0],
                ],
              },
              properties: {},
            },
          ],
        },
      },
    ]);

    expect(graph.edges.length).toBe(3);
    for (const edge of graph.edges) {
      expect(edge.points?.length).toBe(2);
    }
  });
});
