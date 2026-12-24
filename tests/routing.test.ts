import { describe, expect, test } from "bun:test";
import { PositionTracker } from "../src/core/position.ts";
import {
  buildRoadGraphFromGeoJson,
  classifyTurnManeuver,
  evaluateRouteProgress,
  findRoute,
  snapPositionToRoadGraph,
} from "../src/core/routing.ts";
import type { MapFeatureCollection } from "../src/core/types.ts";

describe("routing: 道路グラフ構築と立体交差分離", () => {
  test("平面交差する 2 路線を共有交差点ノードで接続する", () => {
    const collection: MapFeatureCollection = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [-50, 0, 0],
              [50, 0, 0],
            ],
          },
          properties: { name: "東西線" },
        },
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [0, -50, 0],
              [0, 50, 0],
            ],
          },
          properties: { name: "南北線" },
        },
      ],
    };

    const graph = buildRoadGraphFromGeoJson([{ layerId: "road", collection }]);
    expect(graph.nodes).toHaveLength(5);
    expect(graph.edges).toHaveLength(4);

    const route = findRoute(
      graph,
      { x: -50, y: 0, z: 0 },
      { x: 0, y: 0, z: 50 },
    );
    expect(route).not.toBeNull();
    expect(route!.totalDistanceM).toBeCloseTo(100, 4);
    expect(route!.steps.some((s) => s.maneuver === "left")).toBe(true);
  });

  test("鉛直差が 2.5m を超える立体交差は結合しない", () => {
    const collection: MapFeatureCollection = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [-50, 0, 0],
              [50, 0, 0],
            ],
          },
          properties: { name: "地平面道路" },
        },
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [0, -50, 6],
              [0, 50, 6],
            ],
          },
          properties: { name: "高架道路" },
        },
      ],
    };

    const graph = buildRoadGraphFromGeoJson([{ layerId: "road", collection }]);
    expect(graph.nodes).toHaveLength(4);
    expect(graph.edges).toHaveLength(2);

    const route = findRoute(
      graph,
      { x: -50, y: 0, z: 0 },
      { x: 0, y: 6, z: 50 },
    );
    expect(route).toBeNull();
  });

  test("一方通行エッジの逆行を禁止する", () => {
    const collection: MapFeatureCollection = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [0, 0, 0],
              [100, 0, 0],
            ],
          },
          properties: { oneWay: true },
        },
      ],
    };
    const graph = buildRoadGraphFromGeoJson([{ layerId: "road", collection }]);
    expect(
      findRoute(graph, { x: 0, y: 0, z: 0 }, { x: 100, y: 0, z: 0 }),
    ).not.toBeNull();
    expect(
      findRoute(graph, { x: 100, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }),
    ).toBeNull();
  });

  test("structure / isTunnel 属性を RoadEdge に伝搬・正規化する", () => {
    const collection: MapFeatureCollection = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [0, 0, 0],
              [50, 0, 0],
            ],
          },
          properties: { structure: "surface", name: "地上区間" },
        },
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [0, 20, 0],
              [50, 20, 0],
            ],
          },
          properties: { structure: "bridge", name: "橋梁区間" },
        },
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [0, 40, 0],
              [50, 40, 0],
            ],
          },
          properties: { structure: "tunnel", name: "トンネル区間A" },
        },
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [0, 60, 0],
              [50, 60, 0],
            ],
          },
          properties: { isTunnel: true, name: "トンネル区間B" },
        },
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [0, 80, 0],
              [50, 80, 0],
            ],
          },
          properties: {
            structure: "tunnel",
            isTunnel: false,
            name: "トンネル優先",
          },
        },
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [0, 100, 0],
              [50, 100, 0],
            ],
          },
          properties: { isTunnel: false, name: "明示非トンネル" },
        },
      ],
    };

    const graph = buildRoadGraphFromGeoJson([{ layerId: "road", collection }]);
    const byName = new Map(graph.edges.map((e) => [e.name, e]));
    expect(byName.get("地上区間")?.structure).toBe("surface");
    expect(byName.get("地上区間")?.isTunnel).toBeUndefined();
    expect(byName.get("橋梁区間")?.structure).toBe("bridge");
    expect(byName.get("橋梁区間")?.isTunnel).toBeUndefined();
    expect(byName.get("トンネル区間A")?.structure).toBe("tunnel");
    expect(byName.get("トンネル区間A")?.isTunnel).toBe(true);
    expect(byName.get("トンネル区間B")?.structure).toBe("tunnel");
    expect(byName.get("トンネル区間B")?.isTunnel).toBe(true);
    expect(byName.get("トンネル優先")?.structure).toBe("tunnel");
    expect(byName.get("トンネル優先")?.isTunnel).toBe(true);
    expect(byName.get("明示非トンネル")?.structure).toBeUndefined();
    expect(byName.get("明示非トンネル")?.isTunnel).toBe(false);
  });

  test("トンネルと地上道路は |Δy| <= gradeSeparationM でも途中交差・途中 T 字スナップしない", () => {
    const collection: MapFeatureCollection = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [-50, 0, 0],
              [50, 0, 0],
            ],
          },
          properties: { name: "地上東西線", structure: "surface" },
        },
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [0, -50, 1],
              [0, 50, 1],
            ],
          },
          properties: { name: "トンネル南北線", isTunnel: true },
        },
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [20, 0.5, 0],
              [20, 30, 0],
            ],
          },
          properties: { name: "地上T字支線", structure: "surface" },
        },
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [0, 20, 1],
              [30, 20, 1],
            ],
          },
          properties: { name: "地上発トンネル途中接近" },
        },
      ],
    };

    const graph = buildRoadGraphFromGeoJson([{ layerId: "road", collection }]);
    // トンネル南北線と地上東西線は分割されない
    const tunnelMainEdges = graph.edges.filter(
      (e) => e.name === "トンネル南北線",
    );
    expect(tunnelMainEdges).toHaveLength(1);
    expect(tunnelMainEdges[0]?.structure).toBe("tunnel");
    expect(tunnelMainEdges[0]?.isTunnel).toBe(true);

    // 地上道路同士（地上東西線と地上T字支線）は従来通り T 字スナップで分割される
    const surfaceMainEdges = graph.edges.filter((e) => e.name === "地上東西線");
    expect(surfaceMainEdges).toHaveLength(2);

    // トンネル南北線と地上東西線は到達不能
    expect(
      findRoute(graph, { x: -50, y: 0, z: 0 }, { x: 0, y: 1, z: 50 }),
    ).toBeNull();
    // 地上からトンネル途中へ近接した線も接続されない
    expect(
      findRoute(graph, { x: 30, y: 1, z: 20 }, { x: 0, y: 1, z: 50 }),
    ).toBeNull();
  });

  test("坑口ノードの共有端点ではトンネルと地上道路が接続し、別地上道路へもスナップできる", () => {
    const collection: MapFeatureCollection = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [-50, 0, 0],
              [0, 0, 0],
            ],
          },
          properties: { name: "地上アプローチ", structure: "surface" },
        },
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [0, 0, 0],
              [60, 0, 0],
            ],
          },
          properties: { name: "地下本線", structure: "tunnel" },
        },
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [0, -30, 0],
              [0, 30, 0],
            ],
          },
          properties: { name: "坑口交差地上線", structure: "surface" },
        },
      ],
    };

    const graph = buildRoadGraphFromGeoJson([{ layerId: "road", collection }]);
    // 地上アプローチ → 地下本線 は坑口ノード共有で接続される
    const route = findRoute(
      graph,
      { x: -50, y: 0, z: 0 },
      { x: 60, y: 0, z: 0 },
    );
    expect(route).not.toBeNull();
    expect(route!.totalDistanceM).toBeCloseTo(110, 4);

    // 地下本線自体は途中分割されない
    expect(graph.edges.filter((e) => e.name === "地下本線")).toHaveLength(1);
    // 共有坑口ノードには非トンネル端点属性も含まれるため、坑口交差地上線との T 字接続は許可される
    expect(graph.edges.filter((e) => e.name === "坑口交差地上線")).toHaveLength(
      2,
    );
  });
});

describe("routing: スナップ・案内分類・進行評価", () => {
  test("折れ角からマヌーバ種別を正しく分類する", () => {
    expect(classifyTurnManeuver(0)).toBe("straight");
    expect(classifyTurnManeuver(35)).toBe("slight-right");
    expect(classifyTurnManeuver(90)).toBe("right");
    expect(classifyTurnManeuver(140)).toBe("sharp-right");
    expect(classifyTurnManeuver(175)).toBe("uturn");
    expect(classifyTurnManeuver(-90)).toBe("left");
  });

  test("snapPositionToRoadGraph が進行角一致エッジを優先する", () => {
    const collection: MapFeatureCollection = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [-20, 0, 0],
              [20, 0, 0],
            ],
          },
          properties: { name: "東西", oneWay: true },
        },
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [0, -20, 0],
              [0, 20, 0],
            ],
          },
          properties: { name: "南北", oneWay: true },
        },
      ],
    };
    const graph = buildRoadGraphFromGeoJson([{ layerId: "road", collection }]);
    const snapped = snapPositionToRoadGraph({ x: 0, y: 0, z: 0 }, graph, {
      yawDeg: 0,
    });
    expect(snapped).not.toBeNull();
    expect(snapped!.edgeHeadingDeg).toBeCloseTo(0, 2);
  });

  test("evaluateRouteProgress が逸脱と到着を判定する", () => {
    const plan = {
      points: [
        { x: 0, y: 0, z: 0 },
        { x: 100, y: 0, z: 0 },
      ],
      nodeIds: ["n0", "n1"],
      edgeIds: ["e0"],
      totalDistanceM: 100,
      steps: [
        {
          index: 0,
          maneuver: "depart" as const,
          distanceM: 100,
          instruction: "出発します",
          edgeId: "e0",
          point: { x: 0, y: 0, z: 0 },
          turnAngleDeg: 0,
        },
        {
          index: 1,
          maneuver: "arrive" as const,
          distanceM: 0,
          instruction: "目的地に到着します",
          edgeId: "e0",
          point: { x: 100, y: 0, z: 0 },
          turnAngleDeg: 0,
        },
      ],
    };

    const offRoute = evaluateRouteProgress({ x: 50, y: 0, z: 30 }, plan);
    expect(offRoute.isOffRoute).toBe(true);
    expect(offRoute.deviationM).toBeCloseTo(30, 4);

    const arrived = evaluateRouteProgress({ x: 96, y: 0, z: 1 }, plan);
    expect(arrived.isOffRoute).toBe(false);
    expect(arrived.isArrived).toBe(true);
  });

  test("PositionTracker が速度・方位を EMA 平滑化し購読通知する", () => {
    const tracker = new PositionTracker({
      speedSmoothingAlpha: 1,
      headingSmoothingAlpha: 0.5,
    });
    const events: Array<number | null> = [];
    const unsubscribe = tracker.subscribe((snap) => {
      events.push(snap ? snap.sampleCount : null);
    });

    tracker.pushSample({
      timestampMs: 0,
      x: 0,
      y: 0,
      z: 0,
      yawDeg: 350,
      source: "osc",
    });
    // 基準間隔 0.1s (10Hz) 入力時は指定 alpha=0.5 がそのまま適用される
    const second = tracker.pushSample({
      timestampMs: 100,
      x: 0,
      y: 0,
      z: 0.5,
      yawDeg: 10,
      source: "osc",
    });
    expect(second.speedMps).toBeCloseTo(5, 4);
    expect(second.yawDeg).toBeCloseTo(0, 4);
    expect(events).toEqual([null, 1, 2]);

    unsubscribe();
    tracker.reset();
    expect(tracker.getSnapshot()).toBeNull();
  });
});
