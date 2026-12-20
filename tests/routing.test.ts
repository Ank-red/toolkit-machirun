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
