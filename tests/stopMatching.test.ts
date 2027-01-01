import { describe, expect, test } from "bun:test";
import { worldToGeo } from "../src/core/geo.ts";
import type {
  MapLayerSource,
  WorldCoordinateTransform,
  WorldPoint,
} from "../src/core/types.ts";
import {
  buildRoadGraphFromGeoJson,
  buildSequentialStopsRoute,
  composeActiveMultiStopRoute,
  evaluateRouteProgress,
  normalizeStopNameForMatch,
  resolveStopSequenceWorldPoints,
} from "../src/routing/index.ts";

const SYNTHETIC_TRANSFORM: WorldCoordinateTransform = {
  originX: 0,
  originZ: 0,
  originY: 0,
  originLon: 139.0,
  originLat: 35.0,
  metersPerDegreeLon: 91_288,
  metersPerDegreeLat: 110_941,
  rotationDeg: 0,
  invertZ: false,
};

function toGeoCoord(wp: WorldPoint): readonly [number, number] {
  const g = worldToGeo(wp, SYNTHETIC_TRANSFORM);
  return [g.lon, g.lat];
}

function makeStopLayers(): readonly MapLayerSource[] {
  return [
    {
      entry: {
        id: "bus-stops",
        name: "バス停",
        category: "bus-stop",
        url: "/stops.geojson",
      },
      visible: true,
      collection: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            id: "s-city-dep",
            geometry: {
              type: "Point",
              coordinates: toGeoCoord({ x: 0, y: 0, z: 0 }),
            },
            properties: { name: "市役所前（発）" },
          },
          {
            type: "Feature",
            id: "s-city-arr",
            geometry: {
              type: "Point",
              coordinates: toGeoCoord({ x: 10, y: 0, z: 0 }),
            },
            properties: { name: "市役所前（終）" },
          },
          {
            type: "Feature",
            id: "s-newtown",
            geometry: {
              type: "Point",
              coordinates: toGeoCoord({ x: 0, y: 0, z: 100 }),
            },
            properties: { name: "東ヶ丘ニュータウン入り口" },
          },
          {
            type: "Feature",
            id: "s-hospital",
            geometry: {
              type: "Point",
              coordinates: toGeoCoord({ x: 100, y: 0, z: 100 }),
            },
            properties: { name: "中央病院前" },
          },
          {
            type: "Feature",
            id: "s-aoba",
            geometry: {
              type: "Point",
              coordinates: toGeoCoord({ x: 100, y: 0, z: 200 }),
            },
            properties: { name: "青葉口" },
          },
          {
            type: "Feature",
            id: "s-gate-out",
            geometry: {
              type: "Point",
              coordinates: toGeoCoord({ x: 150, y: 0, z: 200 }),
            },
            properties: { name: "北口（往）" },
          },
          {
            type: "Feature",
            id: "s-gate-in",
            geometry: {
              type: "Point",
              coordinates: toGeoCoord({ x: 165, y: 0, z: 200 }),
            },
            properties: { name: "北口（復）" },
          },
          {
            type: "Feature",
            id: "s-park-a",
            geometry: {
              type: "Point",
              coordinates: toGeoCoord({ x: 200, y: 0, z: 200 }),
            },
            properties: { name: "緑ヶ丘公園" },
          },
          {
            type: "Feature",
            id: "s-park-b",
            geometry: {
              type: "Point",
              coordinates: toGeoCoord({ x: 900, y: 0, z: 900 }),
            },
            properties: { name: "緑ヶ丘公園" },
          },
        ],
      },
    },
    {
      entry: {
        id: "public-pois",
        name: "公共施設",
        category: "public",
        url: "/public.geojson",
      },
      visible: true,
      collection: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            id: "p-library",
            geometry: {
              type: "Point",
              coordinates: toGeoCoord({ x: 250, y: 0, z: 200 }),
            },
            properties: { name: "市立図書館" },
          },
        ],
      },
    },
  ];
}

describe("stopMatching: 停留所名正規化と連続照合", () => {
  test("NFKC・末尾括弧補足除去・送り仮名ゆれ正規化を行う", () => {
    expect(normalizeStopNameForMatch("　東ヶ丘ニュータウン入り口　")).toBe(
      normalizeStopNameForMatch("東ヶ丘ニュータウン入口"),
    );
    expect(normalizeStopNameForMatch("中央ターミナル乗り場")).toBe(
      "中央ターミナル乗場",
    );
    expect(normalizeStopNameForMatch("市役所前（発）")).toBe("市役所前");
    expect(normalizeStopNameForMatch("市役所前(終)")).toBe("市役所前");
    expect(normalizeStopNameForMatch("北口（往）")).toBe("北口");
    expect(normalizeStopNameForMatch("北口（復）")).toBe("北口");
    expect(normalizeStopNameForMatch("ＡＢＣ駅（中）")).toBe("ABC駅");
  });

  test("送り仮名・末尾接尾辞・複数標柱（発/終・往/復・距離連続性）・POI フォールバックを正しく解決する", () => {
    const layers = makeStopLayers();
    const outOfRangeGeo = {
      lon: SYNTHETIC_TRANSFORM.originLon + 2.5,
      lat: SYNTHETIC_TRANSFORM.originLat,
    };
    const inRangeGeo = worldToGeo(
      { x: 300, y: 0, z: 200 },
      SYNTHETIC_TRANSFORM,
    );

    const outbound = resolveStopSequenceWorldPoints(
      [
        { name: "市役所前", location: { x: 0, z: 0 } }, // ゼロ座標は無視して（発）へ
        { name: "東ヶ丘ニュータウン入口" }, // 入り口へ正規化一致
        { name: "中央病院", location: outOfRangeGeo }, // 範囲外 lon/lat は無視して中央病院前へ
        { name: "青葉" }, // 青葉口へ許容一致
        { name: "北口" }, // outbound のため（往）
        { name: "緑ヶ丘公園" }, // 前確定位置に近い方（200, 200）を選択
        { name: "市立図書館" }, // public POI フォールバック
        { name: "地理座標指定停留所", location: inRangeGeo },
        { name: "ワールド座標指定停留所", location: { x: 400, y: 2, z: 250 } },
        { name: "存在しない停留所" },
      ],
      layers,
      SYNTHETIC_TRANSFORM,
      { direction: "outbound" },
    );

    expect(outbound[0]?.matchSource).toBe("bus-stop-exact");
    expect(outbound[0]?.matchedFeatureName).toBe("市役所前（発）");
    expect(outbound[0]?.point?.x).toBeCloseTo(0, 1);

    expect(outbound[1]?.matchSource).toBe("bus-stop-exact");
    expect(outbound[1]?.matchedFeatureName).toBe("東ヶ丘ニュータウン入り口");

    expect(outbound[2]?.matchSource).toBe("bus-stop-fuzzy");
    expect(outbound[2]?.matchedFeatureName).toBe("中央病院前");

    expect(outbound[3]?.matchSource).toBe("bus-stop-fuzzy");
    expect(outbound[3]?.matchedFeatureName).toBe("青葉口");

    expect(outbound[4]?.matchSource).toBe("bus-stop-exact");
    expect(outbound[4]?.matchedFeatureName).toBe("北口（往）");

    expect(outbound[5]?.matchSource).toBe("bus-stop-exact");
    expect(outbound[5]?.point?.x).toBeCloseTo(200, 1);

    expect(outbound[6]?.matchSource).toBe("fallback-poi");
    expect(outbound[6]?.matchedCategory).toBe("public");

    expect(outbound[7]?.matchSource).toBe("location-geo");
    expect(outbound[7]?.point?.x).toBeCloseTo(300, 1);

    expect(outbound[8]?.matchSource).toBe("location-world");
    expect(outbound[8]?.point).toEqual({ x: 400, y: 2, z: 250 });

    expect(outbound[9]?.matchSource).toBe("unresolved");
    expect(outbound[9]?.point).toBe(null);

    const inbound = resolveStopSequenceWorldPoints(
      [
        { name: "北口" },
        { name: "市役所前" }, // 終着のため（終）
      ],
      layers,
      SYNTHETIC_TRANSFORM,
      { direction: "inbound" },
    );
    expect(inbound[0]?.matchedFeatureName).toBe("北口（復）");
    expect(inbound[1]?.matchedFeatureName).toBe("市役所前（終）");
  });
});

describe("stopMatching: 連続停留所ルートキャッシュ・動的合成", () => {
  test("静的区間キャッシュと現在地からの高速合成で単一 RoutePlan・到着ステップ・進捗 edgeId を生成する", () => {
    const roadGraph = buildRoadGraphFromGeoJson([
      {
        layerId: "road",
        collection: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: {
                type: "LineString",
                coordinates: [
                  [10, 0],
                  [10, 100],
                  [110, 100],
                  [110, 200],
                ],
              },
              properties: { name: "幹線道路" },
            },
          ],
        },
      },
    ]);

    const resolved = resolveStopSequenceWorldPoints(
      [
        { id: "a", name: "停留所A", location: { x: 10, z: 0 } },
        { id: "b", name: "停留所B", location: { x: 10, z: 100 } },
        { id: "c", name: "停留所C", location: { x: 110, z: 100 } },
        { id: "d", name: "停留所D", location: { x: 110, z: 200 } },
      ],
      [],
      SYNTHETIC_TRANSFORM,
    );

    const cached = buildSequentialStopsRoute(roadGraph, resolved, {
      mode: "driving",
    });
    expect(cached.legs.length).toBe(3);
    expect(cached.legs.every((leg) => leg !== null)).toBe(true);
    expect(cached.fullRoute?.totalDistanceM).toBeCloseTo(300, 1);

    const active = composeActiveMultiStopRoute(roadGraph, cached, {
      currentPosition: { x: 10, y: 0, z: 60 },
      targetStopIndex: 1,
    });
    expect(active).not.toBeNull();
    // 60->100 (40m) + 100m + 100m = 240m
    expect(active!.totalDistanceM).toBeCloseTo(240, 1);

    const stepSumM = active!.steps.reduce((acc, s) => acc + s.distanceM, 0);
    expect(stepSumM).toBeCloseTo(active!.totalDistanceM, 1);

    const arriveSteps = active!.steps.filter((s) => s.maneuver === "arrive");
    expect(arriveSteps.map((s) => s.name)).toEqual([
      "停留所B",
      "停留所C",
      "停留所D",
    ]);

    const progress = evaluateRouteProgress({ x: 10, y: 0, z: 80 }, active!);
    expect(progress.edgeId).not.toBeNull();
    expect(progress.remainingDistanceM).toBeCloseTo(220, 1);
  });

  test("未解決停留所を含んでも例外を出さず処理し、有効区間なし時は null を返す", () => {
    const roadGraph = buildRoadGraphFromGeoJson([
      {
        layerId: "road",
        collection: {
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
              properties: {},
            },
          ],
        },
      },
    ]);
    const resolved = resolveStopSequenceWorldPoints(
      [{ name: "未解決1" }, { name: "未解決2" }],
      [],
      SYNTHETIC_TRANSFORM,
    );
    const cached = buildSequentialStopsRoute(roadGraph, resolved);
    expect(cached.legs).toEqual([null]);
    expect(cached.fullRoute).toBe(null);
    expect(
      composeActiveMultiStopRoute(roadGraph, cached, { targetStopIndex: 0 }),
    ).toBe(null);
  });

  test("未解決区間が途中に混在してもワープ直線連結せず、segmentEdgeIds がずれない", () => {
    const roadGraph = buildRoadGraphFromGeoJson([
      {
        layerId: "road",
        collection: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: {
                type: "LineString",
                coordinates: [
                  [10, 0],
                  [110, 0],
                ],
              },
              properties: { name: "西区間" },
            },
            {
              type: "Feature",
              geometry: {
                type: "LineString",
                coordinates: [
                  [310, 0],
                  [410, 0],
                ],
              },
              properties: { name: "東区間" },
            },
          ],
        },
      },
    ]);
    const resolved = resolveStopSequenceWorldPoints(
      [
        { name: "S1", location: { x: 10, z: 0 } },
        { name: "S2", location: { x: 110, z: 0 } },
        { name: "S3", location: { x: 310, z: 0 } },
        { name: "S4", location: { x: 410, z: 0 } },
      ],
      [],
      SYNTHETIC_TRANSFORM,
    );
    const cached = buildSequentialStopsRoute(roadGraph, resolved);
    expect(cached.legs[0]).not.toBeNull();
    expect(cached.legs[1]).toBeNull();
    expect(cached.legs[2]).not.toBeNull();
    expect(cached.fullRoute).toBeNull();

    // targetStopIndex=0 ではギャップ手前の S1->S2 区間のみ返りワープ直線を含まない
    const active = composeActiveMultiStopRoute(roadGraph, cached, {
      targetStopIndex: 0,
    });
    expect(active).not.toBeNull();
    expect(active!.totalDistanceM).toBeCloseTo(100, 1);
    expect(active!.points[active!.points.length - 1]?.x).toBeCloseTo(110, 1);

    // 現在地から目標停留所へ到達不能（approach === null）なら後続区間だけ繋がず null
    const unreachableApproach = composeActiveMultiStopRoute(roadGraph, cached, {
      currentPosition: { x: 360, y: 0, z: 0 },
      targetStopIndex: 0,
    });
    expect(unreachableApproach).toBeNull();

    // fallbackToRemainingLegs: true 指定時はアプローチ失敗でも targetStopIndex 以降の連続キャッシュ区間を保持する
    const fallbackRemaining = composeActiveMultiStopRoute(roadGraph, cached, {
      currentPosition: { x: 360, y: 0, z: 0 },
      targetStopIndex: 0,
      fallbackToRemainingLegs: true,
    });
    expect(fallbackRemaining).not.toBeNull();
    expect(fallbackRemaining!.totalDistanceM).toBeCloseTo(100, 1);
    expect(fallbackRemaining!.points[0]?.x).toBeCloseTo(10, 1);
    expect(
      fallbackRemaining!.points[fallbackRemaining!.points.length - 1]?.x,
    ).toBeCloseTo(110, 1);

    // 終着停留所（残余区間 0 件）でアプローチも到達不能な場合は fallbackToRemainingLegs: true でも null を返す
    const fallbackAtLastStop = composeActiveMultiStopRoute(roadGraph, cached, {
      currentPosition: { x: 60, y: 0, z: 0 },
      targetStopIndex: 3,
      fallbackToRemainingLegs: true,
    });
    expect(fallbackAtLastStop).toBeNull();

    // evaluateRouteProgress が合成後の各セグメント edgeId を正確に返す
    const prog = evaluateRouteProgress({ x: 60, y: 0, z: 0 }, active!);
    expect(prog.edgeId).toBe(cached.legs[0]!.edgeIds[0]!);
  });

  test("snapMode / startSnapMode / goalSnapMode / maxSnapDistanceM / surfaceFallbackMaxDistanceM を透過指定できる", () => {
    const gradeGraph = buildRoadGraphFromGeoJson([
      {
        layerId: "road",
        collection: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: {
                type: "LineString",
                coordinates: [
                  [0, 0, 5],
                  [100, 0, 5],
                  [200, 0, 5],
                ],
              },
              properties: { name: "高台地上道", structure: "surface" },
            },
            {
              type: "Feature",
              geometry: {
                type: "LineString",
                coordinates: [
                  [0, 0, -10],
                  [200, 0, -10],
                ],
              },
              properties: { name: "地下トンネル", structure: "tunnel" },
            },
          ],
        },
      },
    ]);

    // 停留所の y が道路標高(y=5)と大きく乖離していても snapMode: "2d-surface" で地上道区間キャッシュを構築できる
    const stops = resolveStopSequenceWorldPoints(
      [
        { id: "s1", name: "高台発", location: { x: 10, y: -4, z: 2 } },
        { id: "s2", name: "高台着", location: { x: 190, y: -4, z: 2 } },
      ],
      [],
      SYNTHETIC_TRANSFORM,
    );
    const strictCached = buildSequentialStopsRoute(gradeGraph, stops, {
      mode: "driving",
      snapMode: "3d-strict",
      strictElevationDiffM: 2,
    });
    expect(strictCached.legs[0]).toBeNull();

    const surfaceCached = buildSequentialStopsRoute(gradeGraph, stops, {
      mode: "driving",
      snapMode: "2d-surface",
      maxSnapDistanceM: 50,
    });
    expect(surfaceCached.legs[0]).not.toBeNull();
    expect(surfaceCached.fullRoute?.points[0]?.y).toBeCloseTo(5, 1);

    // 3d-strict + maxSnapDistanceM では標高差 20m の現在地からアプローチ失敗する
    const strictApproach = composeActiveMultiStopRoute(
      gradeGraph,
      surfaceCached,
      {
        currentPosition: { x: 20, y: 25, z: 10 },
        targetStopIndex: 1,
        startSnapMode: "3d-strict",
        goalSnapMode: "2d-surface",
        strictElevationDiffM: 3,
        maxSnapDistanceM: 50,
      },
    );
    expect(strictApproach).toBeNull();

    // surfaceFallbackMaxDistanceM 指定時は第1試行失敗後に 2d-surface で地上道へ救済スナップして結合する
    const rescuedApproach = composeActiveMultiStopRoute(
      gradeGraph,
      surfaceCached,
      {
        currentPosition: { x: 20, y: 25, z: 10 },
        targetStopIndex: 1,
        startSnapMode: "3d-strict",
        goalSnapMode: "2d-surface",
        strictElevationDiffM: 3,
        maxSnapDistanceM: 50,
        surfaceFallbackMaxDistanceM: 80,
      },
    );
    expect(rescuedApproach).not.toBeNull();
    expect(rescuedApproach!.totalDistanceM).toBeCloseTo(170, 1);
  });
});
