import { describe, expect, test } from "bun:test";
import {
  computeVisibleXyzTiles,
  projectGeoToScreen,
  unprojectScreenToGeo,
} from "../src/core/geo.ts";
import { hitTestMapFeatures } from "../src/core/geoHitTest.ts";
import {
  findNearestPlaceAtScreenPoint,
  searchMapFeatures,
} from "../src/core/layers.ts";
import { PositionTracker } from "../src/core/position.ts";
import type {
  MapLayerSource,
  MapViewport,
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
      motionHint: "vehicle",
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
      motionHint: "vehicle",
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
      motionHint: "vehicle",
      source: "osc",
    });
    // invertZ: true では -Z が北（lat 増加方向）
    const s1 = tracker.pushSample({
      timestampMs: 1_500,
      x: 0,
      y: 0,
      z: -4,
      yawDeg: 90,
      motionHint: "vehicle",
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
