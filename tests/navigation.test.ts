import { describe, expect, test } from "bun:test";
import {
  extractNamedRouteEndpoints,
  fetchCloudMapBundle,
} from "../src/core/cloud.ts";
import {
  computeVisibleXyzTiles,
  hitTestMapFeatures,
  projectGeoToScreen,
  unprojectScreenToGeo,
} from "../src/core/geo.ts";
import {
  findNearestPlaceAtScreenPoint,
  searchMapFeatures,
} from "../src/core/layers.ts";
import {
  CanvasLabelQueue,
  LABEL_PRIORITY,
  screenAabbOverlaps,
} from "../src/core/mapCanvasLabels.ts";
import { PositionTracker } from "../src/core/position.ts";
import {
  buildRoadGraphFromGeoJson,
  evaluateRouteProgress,
  findRoute,
} from "../src/core/routing.ts";
import type {
  MapFeatureCollection,
  MapLayerSource,
  MapViewport,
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

describe("PositionTracker: 進行方向ベクトル自動方位補正", () => {
  test("180°逆向きカメラを直線移動で自動較正し、停車後の回転にもオフセット維持で即追従する", () => {
    const tracker = new PositionTracker();
    const s0 = tracker.pushSample({
      timestampMs: 0,
      x: 0,
      y: 0,
      z: 0,
      yawDeg: 180,
      source: "osc",
    });
    expect(s0.headingCalibrated).toBe(false);

    // 北 (+Z) へ 5m / 2s = 2.5 m/s 直進（真北 0° に対して生 yaw は 180°）
    const s1 = tracker.pushSample({
      timestampMs: 2_000,
      x: 0,
      y: 0,
      z: 5,
      yawDeg: 180,
      source: "osc",
    });
    expect(s1.headingCalibrated).toBe(true);
    expect(s1.rawYawDeg).toBeCloseTo(180, 4);
    expect(s1.courseOverGroundDeg).toBeCloseTo(0, 4);
    expect(s1.headingOffsetDeg).toBeCloseTo(180, 4);
    expect(s1.yawDeg).toBeCloseTo(0, 4);

    // 停車後にその場で東を向く（生 yaw = 270° -> 補正後 = 90°）
    const s2 = tracker.pushSample({
      timestampMs: 3_000,
      x: 0,
      y: 0,
      z: 5,
      yawDeg: 270,
      source: "osc",
    });
    expect(s2.headingOffsetDeg).toBeCloseTo(180, 4);
    expect(s2.yawDeg).toBeCloseTo(90, 4);

    // reset で較正状態も初期化
    tracker.reset();
    const s3 = tracker.pushSample({
      timestampMs: 4_000,
      x: 0,
      y: 0,
      z: 5,
      yawDeg: 90,
      source: "osc",
    });
    expect(s3.headingCalibrated).toBe(false);
    expect(s3.headingOffsetDeg).toBeUndefined();
    expect(s3.yawDeg).toBeCloseTo(90, 4);
  });

  test("90°横向きカメラを較正し、coordinateTransform 回転込みでも真北基準 CoG を算出する", () => {
    const tracker = new PositionTracker({
      coordinateTransform: {
        ...SAMPLE_TRANSFORM,
        rotationDeg: 0,
        invertZ: true,
      },
    });
    tracker.pushSample({
      timestampMs: 0,
      x: 0,
      y: 0,
      z: 0,
      yawDeg: 90,
      source: "osc",
    });
    // invertZ: true では -Z が北（lat 増加方向）
    const s1 = tracker.pushSample({
      timestampMs: 1_500,
      x: 0,
      y: 0,
      z: -4,
      yawDeg: 90,
      source: "osc",
    });
    expect(s1.headingCalibrated).toBe(true);
    expect(s1.courseOverGroundDeg).toBeCloseTo(0, 3);
    expect(s1.headingOffsetDeg).toBeCloseTo(270, 3);
    expect(s1.yawDeg).toBeCloseTo(0, 3);
  });

  test("低速ノイズおよび往復（低直線率）では較正を発動しない", () => {
    const slowTracker = new PositionTracker();
    slowTracker.pushSample({
      timestampMs: 0,
      x: 0,
      y: 0,
      z: 0,
      yawDeg: 90,
      source: "osc",
    });
    const slowNext = slowTracker.pushSample({
      timestampMs: 5_000,
      x: 0,
      y: 0,
      z: 2, // 0.4 m/s < 1.0 m/s
      yawDeg: 90,
      source: "osc",
    });
    expect(slowNext.headingCalibrated).toBe(false);

    const zigzagTracker = new PositionTracker();
    zigzagTracker.pushSample({
      timestampMs: 0,
      x: 0,
      y: 0,
      z: 0,
      yawDeg: 180,
      source: "osc",
    });
    zigzagTracker.pushSample({
      timestampMs: 500,
      x: 1.5,
      y: 0,
      z: 0, // chord=1.5m < 1.8m
      yawDeg: 180,
      source: "osc",
    });
    zigzagTracker.pushSample({
      timestampMs: 1_000,
      x: 0.2,
      y: 0,
      z: 1.0, // path=3.14m, chord=1.02m < 1.8m
      yawDeg: 180,
      source: "osc",
    });
    const back = zigzagTracker.pushSample({
      timestampMs: 1_500,
      x: 1.8,
      y: 0,
      z: 0.6, // step=1.65m, path=4.79m, chord=1.90m >= 1.8m, straightness=0.40 < 0.80
      yawDeg: 180,
      source: "osc",
    });
    expect(back.headingCalibrated).toBe(false);
  });

  test("yawDeg なし入力では移動中に CoG 追従し、停車時は直前の有効方位を保持する", () => {
    const tracker = new PositionTracker({ headingSmoothingAlpha: 1 });
    tracker.pushSample({
      timestampMs: 0,
      x: 0,
      y: 0,
      z: 0,
      source: "gps",
    });
    const moving = tracker.pushSample({
      timestampMs: 1_000,
      x: 5,
      y: 0,
      z: 0,
      source: "gps",
    });
    expect(moving.yawDeg).toBeCloseTo(90, 3);
    expect(moving.rawYawDeg).toBeUndefined();

    const stopped = tracker.pushSample({
      timestampMs: 2_000,
      x: 5,
      y: 0,
      z: 0,
      source: "gps",
    });
    expect(stopped.yawDeg).toBeCloseTo(90, 3);
  });
});

describe("geo: bearingDeg 回転投影・4 隅タイル算出・ヒットテスト一致", () => {
  test("bearingDeg = 0, 45, 90, 180, 270 で投影・逆投影・ヒットテストが < 0.01px 一致する", () => {
    const bearings = [0, 45, 90, 180, 270] as const;
    const layers: MapLayerSource[] = [
      {
        entry: {
          id: "poi",
          name: "地点",
          category: "landmark",
          url: "/poi.geojson",
        },
        visible: true,
        collection: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              id: "target",
              geometry: { type: "Point", coordinates: [135.004, 35.003] },
              properties: { name: "目標地点" },
            },
          ],
        },
      },
    ];

    for (const bearingDeg of bearings) {
      const vp: MapViewport = {
        center: { lon: 135.0, lat: 35.0 },
        zoom: 15,
        widthPx: 800,
        heightPx: 600,
        bearingDeg,
      };
      const screen = projectGeoToScreen({ lon: 135.004, lat: 35.003 }, vp);
      const back = unprojectScreenToGeo(screen, vp);
      expect(back.lon).toBeCloseTo(135.004, 6);
      expect(back.lat).toBeCloseTo(35.003, 6);

      const hit = hitTestMapFeatures(screen, layers, vp);
      expect(hit).not.toBeNull();
      expect(hit!.feature.id).toBe("target");
      expect(hit!.distancePx).toBeLessThan(0.01);
    }
  });

  test("45°回転時に computeVisibleXyzTiles が 4 隅逆投影による包含タイル集合を返す", () => {
    const baseVp: MapViewport = {
      center: { lon: 135.0, lat: 35.0 },
      zoom: 14,
      widthPx: 600,
      heightPx: 600,
      bearingDeg: 0,
    };
    const rotVp: MapViewport = { ...baseVp, bearingDeg: 45 };
    const cfg = {
      tileUrlTemplate: "https://tiles.example/{z}/{x}/{y}.png",
      minZoom: 0,
      maxZoom: 18,
      maxTiles: 64,
    };
    const baseTiles = computeVisibleXyzTiles(baseVp, cfg);
    const rotTiles = computeVisibleXyzTiles(rotVp, cfg);
    expect(rotTiles.length).toBeGreaterThanOrEqual(baseTiles.length);
  });
});

describe("layers/search: 横断検索・建物ポリゴン非表示 POI 逆引き", () => {
  const sampleLayers: MapLayerSource[] = [
    {
      entry: {
        id: "buildings",
        name: "建物",
        category: "building",
        url: "/buildings.geojson",
        zIndex: 10,
      },
      visible: true,
      collection: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            id: "b-1",
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [-0.002, -0.002],
                  [0.002, -0.002],
                  [0.002, 0.002],
                  [-0.002, 0.002],
                  [-0.002, -0.002],
                ],
              ],
            },
            properties: { name: "区画A" },
          },
        ],
      },
    },
    {
      entry: {
        id: "hidden-shops",
        name: "商業施設",
        category: "shop",
        url: "/shops.geojson",
        zIndex: 55,
      },
      visible: false,
      collection: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            id: "shop-exact",
            geometry: { type: "Point", coordinates: [0.0002, 0.0001] },
            properties: { name: "カフェ" },
          },
          {
            type: "Feature",
            id: "shop-prefix",
            geometry: { type: "Point", coordinates: [0.01, 0.01] },
            properties: { name: "カフェ北店" },
          },
          {
            type: "Feature",
            id: "shop-part-near",
            geometry: { type: "Point", coordinates: [0.001, 0.001] },
            properties: { name: "駅前カフェ" },
          },
          {
            type: "Feature",
            id: "shop-part-far",
            geometry: { type: "Point", coordinates: [0.05, 0.05] },
            properties: { name: "港カフェ" },
          },
          {
            type: "Feature",
            id: "stop-prop",
            geometry: { type: "Point", coordinates: [0.02, 0.0] },
            properties: { BusStopName: "中央停留所" },
          },
        ],
      },
    },
  ];

  test("searchMapFeatures が非表示レイヤー横断で完全一致 > 前方一致 > 部分一致・同点距離昇順に返す", () => {
    const results = searchMapFeatures(sampleLayers, {
      query: "カフェ",
      referencePoint: [0, 0],
    });
    expect(results.map((r) => r.feature.id)).toEqual([
      "shop-exact",
      "shop-prefix",
      "shop-part-near",
      "shop-part-far",
    ]);
    expect(results[0]!.distanceM).toBeDefined();

    const stopHits = searchMapFeatures(sampleLayers, { query: "中央停留所" });
    expect(stopHits).toHaveLength(1);
    expect(stopHits[0]!.feature.id).toBe("stop-prop");
  });

  test("findNearestPlaceAtScreenPoint が回転状態でも建物クリックから非表示 POI を逆引きする", () => {
    const vp: MapViewport = {
      center: { lon: 0, lat: 0 },
      zoom: 15,
      widthPx: 800,
      heightPx: 600,
      bearingDeg: 45,
    };
    // 建物内部の空き領域をクリック
    const clickPt = projectGeoToScreen({ lon: -0.0005, lat: -0.0005 }, vp);
    const resolved = findNearestPlaceAtScreenPoint(clickPt, sampleLayers, vp);
    expect(resolved).not.toBeNull();
    expect(resolved!.feature.id).toBe("shop-exact");

    const disabled = findNearestPlaceAtScreenPoint(clickPt, sampleLayers, vp, {
      includeHiddenPois: false,
    });
    expect(disabled?.feature.id).toBe("b-1");
  });

  test("NFKC 正規化で全角英数・半角カナを一致させ、建物クリック時は外部近傍 POI より建物を優先する", () => {
    const nfkcLayers: MapLayerSource[] = [
      {
        entry: {
          id: "bldg",
          name: "建物",
          category: "building",
          url: "/b.geojson",
          zIndex: 10,
        },
        visible: true,
        collection: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              id: "b-main",
              geometry: {
                type: "Polygon",
                coordinates: [
                  [
                    [0, 0],
                    [0.002, 0],
                    [0.002, 0.002],
                    [0, 0.002],
                    [0, 0],
                  ],
                ],
              },
              properties: { name: "ＡＢＣビル" },
            },
          ],
        },
      },
      {
        entry: {
          id: "hidden-outside",
          name: "店舗",
          category: "shop",
          url: "/s.geojson",
        },
        visible: false,
        collection: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              id: "s-outside",
              geometry: { type: "Point", coordinates: [-0.0001, 0.0005] },
              properties: { name: "ｶﾌｪ" },
            },
          ],
        },
      },
    ];

    expect(
      searchMapFeatures(nfkcLayers, { query: "abc" }).map((r) => r.feature.id),
    ).toEqual(["b-main"]);
    expect(
      searchMapFeatures(nfkcLayers, { query: "カフェ" }).map(
        (r) => r.feature.id,
      ),
    ).toEqual(["s-outside"]);

    const vp: MapViewport = {
      center: { lon: 0.001, lat: 0.001 },
      zoom: 16,
      widthPx: 800,
      heightPx: 600,
    };
    // 建物内部かつ外部 POI から近い位置をクリック -> 建物内部 POI は無いため建物自体が返る
    const insideNearEdge = projectGeoToScreen(
      { lon: 0.00005, lat: 0.0005 },
      vp,
    );
    const hit = findNearestPlaceAtScreenPoint(insideNearEdge, nfkcLayers, vp);
    expect(hit?.feature.id).toBe("b-main");
  });
});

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
