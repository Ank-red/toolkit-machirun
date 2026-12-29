import { describe, expect, test } from "bun:test";
import {
  buildRoadGraphFromGeoJson,
  evaluateRouteProgress,
  findRoute,
  snapPositionToRoadGraph,
} from "../src/core/routing.ts";
import type {
  MapFeatureCollection,
  MapLayerSource,
} from "../src/core/types.ts";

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
          properties: {
            name: "不正値区間B",
            junction: true as unknown as string,
          },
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
