import { describe, expect, test } from "bun:test";
import { PositionTracker } from "../src/core/position.ts";
import {
  buildRoadGraphFromGeoJson,
  classifyTurnManeuver,
  evaluateRouteProgress,
  findRoute,
  snapPositionToRoadGraph,
} from "../src/core/routing.ts";
import type {
  MapFeatureCollection,
  MapLayerSource,
} from "../src/core/types.ts";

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
    const second = tracker.pushSample({
      timestampMs: 2_000,
      x: 0,
      y: 0,
      z: 10,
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

describe("routing: 折れ点接続・案内厳格化・スナップ救済・地下徒歩リンク除外", () => {
  test("折れ点（中間頂点）での交差・T字接触・近接スナップを接続しゼロ長セグメントを含まない", () => {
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
              [100, 0, 0],
            ],
          },
          properties: { name: "折れ本線" },
        },
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [50, 0, 0],
              [50, 40, 0],
            ],
          },
          properties: { name: "折れ点T字支線" },
        },
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [49.5, -40, 0],
              [50, 0.5, 0],
              [50, -5, 0],
            ],
          },
          properties: { name: "近接中間頂点線" },
        },
      ],
    };

    const graph = buildRoadGraphFromGeoJson([{ layerId: "road", collection }]);
    const route = findRoute(
      graph,
      { x: 0, y: 0, z: 0 },
      { x: 50, y: 0, z: 40 },
    );
    expect(route).not.toBeNull();
    expect(route!.totalDistanceM).toBeCloseTo(90, 3);

    // ゼロ長セグメントが含まれないこと
    for (const edge of graph.edges) {
      const pts = edge.points ?? [];
      for (let i = 1; i < pts.length; i += 1) {
        const a = pts[i - 1]!;
        const b = pts[i]!;
        expect(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z)).toBeGreaterThan(
          1e-6,
        );
      }
    }
  });

  test("折れ点同士の水平交差（t = 0 / 1 境界）をノード共有で接続し異トンネル属性とは近接スナップしない", () => {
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
              [100, 0, 0],
            ],
          },
          properties: { name: "地上折れ線A", structure: "surface" },
        },
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [50, -40, 0],
              [50, 0, 0],
              [50, 40, 0],
            ],
          },
          properties: { name: "地上折れ線B", structure: "surface" },
        },
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [20, -20, 0],
              [50, 0.2, 0],
              [80, -20, 0],
            ],
          },
          properties: { name: "地下近接折れ線", isTunnel: true },
        },
      ],
    };

    const graph = buildRoadGraphFromGeoJson([{ layerId: "road", collection }]);
    const surfaceRoute = findRoute(
      graph,
      { x: 0, y: 0, z: 0 },
      { x: 50, y: 0, z: 40 },
    );
    expect(surfaceRoute).not.toBeNull();
    expect(surfaceRoute!.totalDistanceM).toBeCloseTo(90, 3);

    // 異トンネル属性間は中間頂点が 0.2m 近接していても非接続
    expect(
      findRoute(graph, { x: 0, y: 0, z: 0 }, { x: 80, y: 0, z: -20 }),
    ).toBeNull();
  });

  test("無名道路同士を結合せず、トンネル進入案内と重複点回避が機能する", () => {
    const graph = {
      schemaVersion: 1 as const,
      nodes: [
        { id: "n0", x: 0, y: 0, z: 0, layerId: "road" },
        { id: "n1", x: 0, y: 0, z: 50, layerId: "road" },
        { id: "n2", x: 0, y: 0, z: 120, layerId: "road" },
      ],
      edges: [
        {
          id: "e0",
          from: "n0",
          to: "n1",
          lengthM: 50,
          layerId: "road",
          points: [
            { x: 0, y: 0, z: 0 },
            { x: 0, y: 0, z: 50 },
            { x: 0, y: 0, z: 50 },
          ],
          isTunnel: false,
        },
        {
          id: "e1",
          from: "n1",
          to: "n2",
          lengthM: 70,
          layerId: "road",
          points: [
            { x: 0, y: 0, z: 50 },
            { x: 0, y: 0, z: 50 },
            { x: 0, y: 0, z: 120 },
          ],
          isTunnel: true,
        },
      ],
    };

    const plan = findRoute(graph, "n0", "n2", { mode: "driving" })!;
    // 重複頂点があっても直進判定になり、無名かつトンネル進入のためステップ分割＋進入案内が出る
    expect(plan.steps).toHaveLength(3);
    expect(plan.steps[1]?.maneuver).toBe("straight");
    expect(plan.steps[1]?.instruction).toContain("トンネルに入ります");

    // 直下トンネル（y = -5）と地上（y = 0）の進捗ワープ防止
    const layeredGraph = {
      schemaVersion: 1 as const,
      nodes: [
        { id: "s0", x: 0, y: 0, z: 0, layerId: "road" },
        { id: "s1", x: 100, y: 0, z: 0, layerId: "road" },
        { id: "t0", x: 100, y: -5, z: 0, layerId: "road" },
        { id: "t1", x: 0, y: -5, z: 0, layerId: "road" },
      ],
      edges: [
        {
          id: "surface-e",
          from: "s0",
          to: "s1",
          lengthM: 100,
          layerId: "road",
          isTunnel: false,
        },
        {
          id: "ramp-e",
          from: "s1",
          to: "t0",
          lengthM: 5,
          layerId: "road",
          isTunnel: true,
        },
        {
          id: "tunnel-e",
          from: "t0",
          to: "t1",
          lengthM: 100,
          layerId: "road",
          isTunnel: true,
        },
      ],
    };
    const layeredPlan = findRoute(layeredGraph, "s0", "t1", {
      mode: "driving",
    })!;
    const surfaceProg = evaluateRouteProgress(
      { x: 50, y: 0, z: 0 },
      layeredPlan,
      { isTunnel: false },
    );
    expect(surfaceProg.edgeId).toBe("surface-e");
    const tunnelProg = evaluateRouteProgress(
      { x: 50, y: -5, z: 0 },
      layeredPlan,
      { isTunnel: true },
    );
    expect(tunnelProg.edgeId).toBe("tunnel-e");
    // 水平 3m ずれた地上位置でも、5m 下の直下トンネルへは進捗ワープしない
    const surfaceOffsetProg = evaluateRouteProgress(
      { x: 50, y: 0, z: 3 },
      layeredPlan,
    );
    expect(surfaceOffsetProg.edgeId).toBe("surface-e");
  });

  test("snapPositionToRoadGraph が 2D 由来地点の高所地上救済と浅い地下トンネル誤スナップ抑止を行う", () => {
    const highGraph = {
      schemaVersion: 1 as const,
      nodes: [
        { id: "a", x: 0, y: 12, z: 0, layerId: "road" },
        { id: "b", x: 100, y: 12, z: 0, layerId: "road" },
      ],
      edges: [
        {
          id: "high-surface",
          from: "a",
          to: "b",
          lengthM: 100,
          layerId: "road",
          structure: "surface" as const,
        },
      ],
    };
    // y = 0 の 2D 由来地点でも高所地上道路へ救済スナップされる
    const rescued = snapPositionToRoadGraph({ x: 50, y: 0, z: 0 }, highGraph);
    expect(rescued?.edgeId).toBe("high-surface");

    // 地上走行中（y = 0）で浅い地下トンネル（y = -1.5, 水平 0m）と地上道路（y = 0, 水平 1.2m）が並ぶ場合は地上を優先
    const shallowGraph = {
      schemaVersion: 1 as const,
      nodes: [
        { id: "t0", x: 0, y: -1.5, z: 0, layerId: "road" },
        { id: "t1", x: 100, y: -1.5, z: 0, layerId: "road" },
        { id: "s0", x: 0, y: 0, z: 1.2, layerId: "road" },
        { id: "s1", x: 100, y: 0, z: 1.2, layerId: "road" },
      ],
      edges: [
        {
          id: "shallow-tunnel",
          from: "t0",
          to: "t1",
          lengthM: 100,
          layerId: "road",
          isTunnel: true,
        },
        {
          id: "surface",
          from: "s0",
          to: "s1",
          lengthM: 100,
          layerId: "road",
          isTunnel: false,
        },
      ],
    };
    const snapped = snapPositionToRoadGraph(
      { x: 50, y: 0, z: 0 },
      shallowGraph,
    );
    expect(snapped?.edgeId).toBe("surface");
  });

  test("transit 経路探索で地下トンネル内部ノードおよび標高差 > 8m ノードから地上停留所へ徒歩貫通しない", () => {
    const graph = {
      schemaVersion: 1 as const,
      nodes: [
        { id: "u0", x: 0, y: 0, z: 0, layerId: "road" },
        { id: "u1", x: 600, y: 0, z: 0, layerId: "road" },
        { id: "h0", x: 0, y: 12, z: 0, layerId: "road" },
        { id: "h1", x: 600, y: 12, z: 0, layerId: "road" },
      ],
      edges: [
        {
          id: "ut",
          from: "u0",
          to: "u1",
          lengthM: 600,
          layerId: "road",
          isTunnel: true,
        },
        {
          id: "ht",
          from: "h0",
          to: "h1",
          lengthM: 600,
          layerId: "road",
          isTunnel: false,
        },
      ],
    };
    const transitLayers: MapLayerSource[] = [
      {
        entry: {
          id: "routes",
          name: "路線",
          category: "bus-route",
          url: "/routes.geojson",
        },
        visible: true,
        collection: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: {
                type: "LineString",
                coordinates: [
                  [0, 0, 0],
                  [600, 0, 0],
                ],
              },
              properties: { routeId: "R1", RouteName: "試験系統" },
            },
          ],
        },
      },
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
              geometry: { type: "Point", coordinates: [0, 0, 0] },
              properties: { BusStopName: "地上停A", routeId: "R1" },
            },
            {
              type: "Feature",
              geometry: { type: "Point", coordinates: [600, 0, 0] },
              properties: { BusStopName: "地上停B", routeId: "R1" },
            },
          ],
        },
      },
    ];

    // 地下トンネル内部ノード u0 から地上停留所へ貫通乗車できない（600m バスの方が速いのに徒歩になる）
    const fromTunnel = findRoute(graph, "u0", "u1", {
      mode: "transit",
      transitLayers,
      coordinateTransform: {
        originX: 0,
        originZ: 0,
        originLon: 135,
        originLat: 35,
        metersPerDegreeLon: 91_288,
        metersPerDegreeLat: 110_941,
      },
    });
    expect(fromTunnel?.travelMode).toBe("walking");

    // 標高差 12m (> 8m) の高所ノード h0 からも地上停留所へ貫通乗車できない
    const fromHigh = findRoute(graph, "h0", "h1", {
      mode: "transit",
      transitLayers,
    });
    expect(fromHigh?.travelMode).toBe("walking");

    // 対照群: 同標高・非トンネル地上ノードならバス乗車が選ばれる
    const surfaceGraph = {
      schemaVersion: 1 as const,
      nodes: [
        { id: "s0", x: 0, y: 0, z: 0, layerId: "road" },
        { id: "s1", x: 600, y: 0, z: 0, layerId: "road" },
      ],
      edges: [
        {
          id: "st",
          from: "s0",
          to: "s1",
          lengthM: 600,
          layerId: "road",
          isTunnel: false,
        },
      ],
    };
    const fromSurface = findRoute(surfaceGraph, "s0", "s1", {
      mode: "transit",
      transitLayers,
    });
    expect(fromSurface?.travelMode).toBe("transit");
  });

  test("properties.junction が roundabout の場合のみ RoadEdge.junction に引き継ぐ", () => {
    const collection: MapFeatureCollection = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [0, 0, 0],
              [20, 0, 0],
            ],
          },
          properties: { name: "環状区間", junction: "roundabout" },
        },
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [0, 20, 0],
              [20, 20, 0],
            ],
          },
          properties: { name: "不正値区間A", junction: "circular" },
        },
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [0, 40, 0],
              [20, 40, 0],
            ],
          },
          properties: { name: "不正値区間B", junction: true },
        },
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [0, 60, 0],
              [20, 60, 0],
            ],
          },
          properties: { name: "未指定区間" },
        },
      ],
    };

    const graph = buildRoadGraphFromGeoJson([{ layerId: "road", collection }]);
    const byName = new Map(graph.edges.map((e) => [e.name, e]));
    expect(byName.get("環状区間")?.junction).toBe("roundabout");
    expect(byName.get("不正値区間A")?.junction).toBeUndefined();
    expect(byName.get("不正値区間B")?.junction).toBeUndefined();
    expect(byName.get("未指定区間")?.junction).toBeUndefined();
  });
});
