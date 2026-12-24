import { describe, expect, test } from "bun:test";
import {
  extractNamedRouteEndpoints,
  fetchCloudMapBundle,
} from "../src/core/cloud.ts";
import {
  CanvasLabelQueue,
  LABEL_PRIORITY,
  screenAabbOverlaps,
} from "../src/core/mapCanvasLabels.ts";
import {
  buildRoadGraphFromGeoJson,
  evaluateRouteProgress,
  findRoute,
} from "../src/core/routing.ts";
import type {
  MapFeatureCollection,
  MapLayerSource,
  RoadGraph,
  WorldCoordinateTransform,
} from "../src/core/types.ts";

const SAMPLE_TRANSFORM: WorldCoordinateTransform = {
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

describe("routing/cloud: マルチモーダル経路探索・仮想分割・正確な進捗 edgeId", () => {
  test("driving は footway を回避し、walking は footway と oneWay 逆行を許可する", () => {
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
          properties: { name: "歩行者通路", roadClass: "footway" },
        },
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [0, 0, 0],
              [0, 60, 0],
              [100, 60, 0],
              [100, 0, 0],
            ],
          },
          properties: {
            name: "迂回幹線",
            roadClass: "arterial",
            speedLimitKmh: 54,
            oneWay: true,
          },
        },
      ],
    };

    const graph = buildRoadGraphFromGeoJson([{ layerId: "road", collection }]);
    const driveFwd = findRoute(
      graph,
      { x: 0, y: 0, z: 0 },
      { x: 100, y: 0, z: 0 },
      { mode: "driving" },
    );
    expect(driveFwd).not.toBeNull();
    expect(driveFwd!.travelMode).toBe("driving");
    expect(driveFwd!.totalDistanceM).toBeCloseTo(220, 3);

    const driveRev = findRoute(
      graph,
      { x: 100, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 },
      { mode: "driving" },
    );
    expect(driveRev).toBeNull();

    const walk = findRoute(
      graph,
      { x: 100, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 },
      { mode: "walking" },
    );
    expect(walk).not.toBeNull();
    expect(walk!.travelMode).toBe("walking");
    expect(walk!.totalDistanceM).toBeCloseTo(100, 3);
  });

  test("長いエッジ途中座標同士を仮想エッジ分割して遠回りせずに直結する", () => {
    const graph: RoadGraph = {
      schemaVersion: 1,
      nodes: [
        { id: "n0", x: 0, y: 0, z: 0, layerId: "road" },
        { id: "n1", x: 200, y: 0, z: 0, layerId: "road" },
      ],
      edges: [
        { id: "e0", from: "n0", to: "n1", lengthM: 200, layerId: "road" },
      ],
    };

    const route = findRoute(
      graph,
      { x: 40, y: 0, z: 0 },
      { x: 90, y: 0, z: 0 },
      { mode: "driving" },
    );
    expect(route).not.toBeNull();
    expect(route!.totalDistanceM).toBeCloseTo(50, 3);
    expect(route!.edgeIds).toEqual(["e0"]);
    // 元グラフが破壊されていないこと
    expect(graph.nodes).toHaveLength(2);
    expect(graph.edges).toHaveLength(1);
  });

  test("transit モードで bus-route/bus-stop から乗降ステップと legs を生成し、空時は徒歩フォールバックする", () => {
    const roadGraph: RoadGraph = {
      schemaVersion: 1,
      nodes: [
        { id: "r0", x: 0, y: 0, z: 0, layerId: "road" },
        { id: "r1", x: 600, y: 0, z: 0, layerId: "road" },
      ],
      edges: [
        {
          id: "road-e0",
          from: "r0",
          to: "r1",
          lengthM: 600,
          layerId: "road",
          roadClass: "street",
        },
      ],
    };

    const transitLayers: MapLayerSource[] = [
      {
        entry: {
          id: "bus-routes",
          name: "路線網",
          category: "bus-route",
          url: "/routes.geojson",
        },
        visible: true,
        collection: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              id: "rt-1",
              geometry: {
                type: "LineString",
                coordinates: [
                  [20, 0, 0],
                  [300, 0, 0],
                  [580, 0, 0],
                ],
              },
              properties: {
                routeId: "L1",
                RouteName: "1系統",
                color: "#0077cc",
              },
            },
          ],
        },
      },
      {
        entry: {
          id: "bus-stops",
          name: "停留所一覧",
          category: "bus-stop",
          url: "/stops.geojson",
        },
        visible: true,
        collection: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              id: "st-a",
              geometry: { type: "Point", coordinates: [20, 0, 0] },
              properties: { BusStopName: "西停留所", routeId: "L1" },
            },
            {
              type: "Feature",
              id: "st-b",
              geometry: { type: "Point", coordinates: [580, 0, 0] },
              properties: { BusStopName: "東停留所", routeId: "L1" },
            },
          ],
        },
      },
    ];

    const transitRoute = findRoute(roadGraph, "r0", "r1", {
      mode: "transit",
      transitLayers,
    });
    expect(transitRoute).not.toBeNull();
    expect(transitRoute!.travelMode).toBe("transit");
    expect(transitRoute!.legs?.some((l) => l.mode === "transit")).toBe(true);
    expect(
      transitRoute!.steps.some((s) =>
        s.instruction.includes("「西停留所」から「1系統」に乗車"),
      ),
    ).toBe(true);
    expect(
      transitRoute!.steps.some((s) =>
        s.instruction.includes("「東停留所」で降車"),
      ),
    ).toBe(true);

    // 公共交通レイヤー未指定時は徒歩フォールバック
    const fallback = findRoute(roadGraph, "r0", "r1", { mode: "transit" });
    expect(fallback).not.toBeNull();
    expect(fallback!.travelMode).toBe("walking");
  });

  test("transit モードで 2 路線の乗り継ぎ時に transfer-transit ステップを生成する", () => {
    const roadGraph: RoadGraph = {
      schemaVersion: 1,
      nodes: [
        { id: "r0", x: 0, y: 0, z: 0, layerId: "road" },
        { id: "r1", x: 1000, y: 0, z: 0, layerId: "road" },
      ],
      edges: [
        {
          id: "road-long",
          from: "r0",
          to: "r1",
          lengthM: 1000,
          layerId: "road",
        },
      ],
    };
    const layers: MapLayerSource[] = [
      {
        entry: {
          id: "routes",
          name: "路線網",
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
                  [500, 0, 0],
                ],
              },
              properties: {
                routeId: "A",
                RouteName: "路線A",
                color: "#1166aa",
              },
            },
            {
              type: "Feature",
              geometry: {
                type: "LineString",
                coordinates: [
                  [520, 0, 0],
                  [1000, 0, 0],
                ],
              },
              properties: {
                routeId: "B",
                RouteName: "路線B",
                color: "#aa3311",
              },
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
              properties: { BusStopName: "始発", routeId: "A" },
            },
            {
              type: "Feature",
              geometry: { type: "Point", coordinates: [500, 0, 0] },
              properties: { BusStopName: "乗換A", routeId: "A" },
            },
            {
              type: "Feature",
              geometry: { type: "Point", coordinates: [520, 0, 0] },
              properties: { BusStopName: "乗換B", routeId: "B" },
            },
            {
              type: "Feature",
              geometry: { type: "Point", coordinates: [1000, 0, 0] },
              properties: { BusStopName: "終点", routeId: "B" },
            },
          ],
        },
      },
    ];

    const route = findRoute(roadGraph, "r0", "r1", {
      mode: "transit",
      transitLayers: layers,
    });
    expect(route).not.toBeNull();
    expect(route!.travelMode).toBe("transit");
    expect(route!.legs?.filter((leg) => leg.mode === "transit")).toHaveLength(
      2,
    );
    expect(
      route!.steps.some((step) => step.maneuver === "transfer-transit"),
    ).toBe(true);
  });

  test("cloud: validateRoadGraph が新任意フィールドを検証し不正値を安全に除外する", async () => {
    const responses = new Map<string, unknown>([
      [
        "https://maps.example.test/manifest.json",
        {
          schemaVersion: 2,
          generatedAt: "2026-01-01T00:00:00Z",
          roadGraphUrl: "./graph.json",
          layers: [],
        },
      ],
      [
        "https://maps.example.test/graph.json",
        {
          schemaVersion: 1,
          nodes: [
            { id: "n0", x: 0, y: 0, z: 0, layerId: "road" },
            { id: "n1", x: 100, y: 0, z: 0, layerId: "road" },
          ],
          edges: [
            {
              id: "e0",
              from: "n0",
              to: "n1",
              lengthM: 100,
              layerId: "road",
              roadClass: "invalid-class",
              allowedModes: ["driving", "teleport", "walking"],
              speedLimitKmh: -10,
              supportCount: 3,
              routeId: "R1",
              routeColor: "#123456",
            },
          ],
        },
      ],
    ]);
    const mockFetch = (async (input: string | URL | Request) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      const body = responses.get(`${url.origin}${url.pathname}`);
      if (!body) return new Response("not found", { status: 404 });
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const bundle = await fetchCloudMapBundle({
      manifestUrl: "https://maps.example.test/manifest.json",
      fetchFn: mockFetch,
    });
    const edge = bundle.roadGraph.edges[0]!;
    expect(edge.roadClass).toBeUndefined();
    expect(edge.allowedModes).toEqual(["driving", "walking"]);
    expect(edge.speedLimitKmh).toBeUndefined();
    expect(edge.supportCount).toBe(3);
    expect(edge.routeId).toBe("R1");
    expect(edge.routeColor).toBe("#123456");
  });

  test("evaluateRouteProgress がステップ統合後でもスナップ対象セグメントの実際の edgeId を返す", () => {
    const graph: RoadGraph = {
      schemaVersion: 1,
      nodes: [
        { id: "n0", x: 0, y: 0, z: 0, layerId: "road" },
        { id: "n1", x: 50, y: 0, z: 0, layerId: "road" },
        { id: "n2", x: 100, y: 0, z: 0, layerId: "road" },
      ],
      edges: [
        {
          id: "edge-first",
          from: "n0",
          to: "n1",
          lengthM: 50,
          layerId: "road",
          name: "中央通り",
        },
        {
          id: "edge-second",
          from: "n1",
          to: "n2",
          lengthM: 50,
          layerId: "road",
          name: "中央通り",
        },
      ],
    };
    const plan = findRoute(graph, "n0", "n2", { mode: "driving" })!;
    // 同一道路の直進でステップ統合されている
    expect(plan.steps).toHaveLength(2);
    expect(plan.edgeIds).toEqual(["edge-first", "edge-second"]);

    const firstSeg = evaluateRouteProgress({ x: 20, y: 0, z: 0 }, plan);
    expect(firstSeg.edgeId).toBe("edge-first");
    const secondSeg = evaluateRouteProgress({ x: 75, y: 0, z: 0 }, plan);
    expect(secondSeg.edgeId).toBe("edge-second");
  });

  test("cloud: ROAD_GRAPH_CATEGORIES は road のみに限定し、building 端点候補優先度は最下位", async () => {
    const responses = new Map<string, unknown>([
      [
        "https://maps.example.test/manifest.json",
        {
          schemaVersion: 2,
          generatedAt: "2026-01-01T00:00:00Z",
          layers: [
            {
              id: "roads",
              name: "道路",
              category: "road",
              url: "./roads.geojson",
            },
            {
              id: "bus",
              name: "路線",
              category: "bus-route",
              url: "./bus.geojson",
            },
            {
              id: "buildings",
              name: "建物",
              category: "building",
              url: "./buildings.geojson",
            },
          ],
        },
      ],
      [
        "https://maps.example.test/roads.geojson",
        {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: {
                type: "LineString",
                coordinates: [
                  [0, 0],
                  [100, 0],
                ],
              },
              properties: { roadClass: "arterial", speedLimitKmh: 50 },
            },
          ],
        },
      ],
      [
        "https://maps.example.test/bus.geojson",
        {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: {
                type: "LineString",
                coordinates: [
                  [0, 50],
                  [100, 50],
                ],
              },
              properties: { routeId: "R99" },
            },
          ],
        },
      ],
      [
        "https://maps.example.test/buildings.geojson",
        {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: { type: "Point", coordinates: [0, 0] },
              properties: { name: "建物X" },
            },
          ],
        },
      ],
    ]);

    const mockFetch = (async (input: string | URL | Request) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      const body = responses.get(`${url.origin}${url.pathname}`);
      if (!body) return new Response("not found", { status: 404 });
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const bundle = await fetchCloudMapBundle({
      manifestUrl: "https://maps.example.test/manifest.json",
      defaultCoordinateTransform: SAMPLE_TRANSFORM,
      fetchFn: mockFetch,
    });
    expect(bundle.roadGraph.edges).toHaveLength(1);
    expect(bundle.roadGraph.edges[0]?.roadClass).toBe("arterial");
    expect(bundle.roadGraph.edges[0]?.speedLimitKmh).toBe(50);

    const endpoints = extractNamedRouteEndpoints(
      bundle.layers,
      bundle.roadGraph,
      SAMPLE_TRANSFORM,
    );
    expect(endpoints.some((e) => e.category === "building")).toBe(true);
  });
});

describe("mapCanvasLabels: 2D AABB 衝突回避ラベルキュー", () => {
  test("優先度順で重なり合う下位ラベルをスキップする", () => {
    expect(
      screenAabbOverlaps(
        { minX: 0, minY: 0, maxX: 50, maxY: 20 },
        { minX: 40, minY: 10, maxX: 80, maxY: 30 },
      ),
    ).toBe(true);
    expect(
      screenAabbOverlaps(
        { minX: 0, minY: 0, maxX: 50, maxY: 20 },
        { minX: 50, minY: 0, maxX: 100, maxY: 20 },
      ),
    ).toBe(false);

    const drawnTexts: string[] = [];
    const mockCtx = {
      font: "",
      textAlign: "left" as CanvasTextAlign,
      textBaseline: "middle" as CanvasTextBaseline,
      lineJoin: "round" as CanvasLineJoin,
      strokeStyle: "",
      fillStyle: "",
      lineWidth: 1,
      save() {},
      restore() {},
      measureText(text: string) {
        return { width: text.length * 10 };
      },
      strokeText() {},
      fillText(text: string) {
        drawnTexts.push(text);
      },
    } as unknown as CanvasRenderingContext2D;

    const queue = new CanvasLabelQueue();
    queue.add({
      text: "道路名",
      x: 100,
      y: 100,
      align: "left",
      baseline: "middle",
      priority: LABEL_PRIORITY.road,
      font: "11px sans-serif",
      textColor: "#fff",
      haloColor: "#000",
      haloWidth: 3,
    });
    queue.add({
      text: "選択施設",
      x: 105,
      y: 102,
      align: "left",
      baseline: "middle",
      priority: LABEL_PRIORITY.selected,
      font: "bold 12px sans-serif",
      textColor: "#fff",
      haloColor: "#000",
      haloWidth: 3,
    });
    queue.add({
      text: "遠方施設",
      x: 300,
      y: 300,
      align: "left",
      baseline: "middle",
      priority: LABEL_PRIORITY.poi,
      font: "11px sans-serif",
      textColor: "#fff",
      haloColor: "#000",
      haloWidth: 3,
    });

    const drawn = queue.flush(mockCtx, 800, 600);
    expect(drawn).toBe(2);
    expect(drawnTexts).toEqual(["選択施設", "遠方施設"]);
  });
});
