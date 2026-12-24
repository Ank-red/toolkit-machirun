import { describe, expect, test } from "bun:test";
import { projectGeoToScreen, worldToGeo } from "../src/core/geo.ts";
import {
  clearMiniMapCanvasCache,
  computeAutoZoomMiniMapViewport,
  DEFAULT_VR_MINIMAP_THEME,
  filterMiniMapLayers,
  MAX_MINIMAP_ZOOM,
  MIN_MINIMAP_ZOOM,
  renderMapCanvasFrame,
  renderNavigationMiniMapDataUrl,
  renderNavigationMiniMapPngBase64,
  renderNavigationMiniMapRgba,
} from "../src/vr-minimap/index.ts";
import {
  filterMiniMapLayers as rootFilterMiniMapLayers,
  renderNavigationMiniMapRgba as rootRenderNavigationMiniMapRgba,
} from "../src/index.ts";

import type {
  MapLayerSource,
  RoadGraph,
  RoutePlan,
  RouteProgress,
  WorldCoordinateTransform,
  WorldPoint,
} from "../src/core/types.ts";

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

function createStraightThenRightRoute(turnDistM: number): {
  plan: RoutePlan;
  progress: RouteProgress;
} {
  const start: WorldPoint = { x: 0, y: 0, z: 0 };
  const turn: WorldPoint = { x: 0, y: 0, z: turnDistM };
  const end: WorldPoint = { x: 80, y: 0, z: turnDistM };
  const plan: RoutePlan = {
    points: [start, turn, end],
    nodeIds: ["n0", "n1", "n2"],
    edgeIds: ["e0", "e1"],
    totalDistanceM: turnDistM + 80,
    steps: [
      {
        index: 0,
        maneuver: "depart",
        distanceM: turnDistM,
        instruction: "出発します",
        point: start,
        turnAngleDeg: 0,
      },
      {
        index: 1,
        maneuver: "right",
        distanceM: 80,
        instruction: "右折します",
        point: turn,
        turnAngleDeg: 90,
      },
      {
        index: 2,
        maneuver: "arrive",
        distanceM: 0,
        instruction: "目的地に到着します",
        point: end,
        turnAngleDeg: 0,
      },
    ],
  };
  const progress: RouteProgress = {
    snappedPoint: start,
    edgeId: "e0",
    distanceAlongRouteM: 0,
    remainingDistanceM: turnDistM + 80,
    nextStepIndex: 1,
    distanceToNextStepM: turnDistM,
    deviationM: 0,
    isOffRoute: false,
    isArrived: false,
  };
  return { plan, progress };
}

describe("vrMiniMap: 自動ズーム・前方バイアス中心計算", () => {
  test("道なり 400m・交差点接近 220m・直前 50m で想定通りにズーム変化し、交差点＋先30mが画面内に収まる", () => {
    const cruise = createStraightThenRightRoute(400);
    const approach = createStraightThenRightRoute(220);
    const near = createStraightThenRightRoute(50);

    const vpCruise = computeAutoZoomMiniMapViewport({
      position: { x: 0, y: 0, z: 0, yawDeg: 0 },
      widthPx: 360,
      heightPx: 360,
      coordinateTransform: SYNTHETIC_TRANSFORM,
      routePlan: cruise.plan,
      routeProgress: cruise.progress,
    });
    const vpApproach = computeAutoZoomMiniMapViewport({
      position: { x: 0, y: 0, z: 0, yawDeg: 0 },
      widthPx: 360,
      heightPx: 360,
      coordinateTransform: SYNTHETIC_TRANSFORM,
      routePlan: approach.plan,
      routeProgress: approach.progress,
    });
    const vpNear = computeAutoZoomMiniMapViewport({
      position: { x: 0, y: 0, z: 0, yawDeg: 0 },
      widthPx: 360,
      heightPx: 360,
      coordinateTransform: SYNTHETIC_TRANSFORM,
      routePlan: near.plan,
      routeProgress: near.progress,
    });

    expect(vpCruise.zoom).toBeGreaterThanOrEqual(17.7);
    expect(vpCruise.zoom).toBeLessThanOrEqual(18.1);
    // 220m 先の交差点が見え始めると巡航時よりズームアウトして前方を収める
    expect(vpApproach.zoom).toBeLessThan(vpCruise.zoom);
    // 直前 50m では接近時より拡大して見やすくする
    expect(vpNear.zoom).toBeGreaterThan(vpApproach.zoom);

    // 直前 50m では交差点と右折先 30m 地点の双方がマージン内に収まる
    const turnScreen = projectGeoToScreen(
      worldToGeo({ x: 0, y: 0, z: 50 }, SYNTHETIC_TRANSFORM),
      vpNear,
    );
    const lookaheadScreen = projectGeoToScreen(
      worldToGeo({ x: 30, y: 0, z: 50 }, SYNTHETIC_TRANSFORM),
      vpNear,
    );
    expect(turnScreen.y).toBeGreaterThan(0);
    expect(turnScreen.y).toBeLessThan(360);
    expect(lookaheadScreen.x).toBeGreaterThan(0);
    expect(lookaheadScreen.x).toBeLessThan(360);
    expect(lookaheadScreen.y).toBeGreaterThan(0);
    expect(lookaheadScreen.y).toBeLessThan(360);
  });

  test("Heading-Up の全主要方位および回転・Z反転変換で現在地が上から約 70% に配置される", () => {
    const pos: WorldPoint = { x: 25, y: 0, z: -15 };
    const rotatedTransform: WorldCoordinateTransform = {
      ...SYNTHETIC_TRANSFORM,
      rotationDeg: 30,
      invertZ: true,
    };

    for (const yawDeg of [0, 90, 180, 270]) {
      const vp = computeAutoZoomMiniMapViewport({
        position: { ...pos, yawDeg },
        widthPx: 320,
        heightPx: 400,
        coordinateTransform: rotatedTransform,
      });
      const projected = projectGeoToScreen(
        worldToGeo(pos, rotatedTransform),
        vp,
      );
      expect(vp.bearingDeg).toBe(yawDeg);
      expect(Math.abs(projected.x - 160)).toBeLessThan(0.5);
      expect(Math.abs(projected.y - 280)).toBeLessThan(0.5);
    }

    const northUp = computeAutoZoomMiniMapViewport({
      position: { ...pos, yawDeg: 135 },
      widthPx: 320,
      heightPx: 400,
      coordinateTransform: SYNTHETIC_TRANSFORM,
      headingUp: false,
    });
    expect(northUp.bearingDeg).toBe(0);
  });

  test("yawDeg 未指定時は経路進行方向の接線角を bearingDeg に採用する", () => {
    const eastRoute: RoutePlan = {
      points: [
        { x: 0, y: 0, z: 0 },
        { x: 200, y: 0, z: 0 },
      ],
      nodeIds: ["a", "b"],
      edgeIds: ["e0"],
      totalDistanceM: 200,
      steps: [],
    };
    const vp = computeAutoZoomMiniMapViewport({
      position: { x: 50, y: 0, z: 0 },
      widthPx: 360,
      heightPx: 360,
      coordinateTransform: SYNTHETIC_TRANSFORM,
      routePlan: eastRoute,
    });
    expect(Math.abs((vp.bearingDeg ?? 0) - 90)).toBeLessThan(0.1);
  });

  test("previousZoom に対して係数 0.35 の指数平滑と [15.2, 18.6] クランプが適用される", () => {
    const base = computeAutoZoomMiniMapViewport({
      position: { x: 0, y: 0, z: 0, yawDeg: 0 },
      widthPx: 360,
      heightPx: 360,
      coordinateTransform: SYNTHETIC_TRANSFORM,
    });
    const smoothed = computeAutoZoomMiniMapViewport({
      position: { x: 0, y: 0, z: 0, yawDeg: 0 },
      widthPx: 360,
      heightPx: 360,
      coordinateTransform: SYNTHETIC_TRANSFORM,
      previousZoom: 16.0,
    });
    const expected = 16.0 + (base.zoom - 16.0) * 0.35;
    expect(Math.abs(smoothed.zoom - expected)).toBeLessThan(1e-6);

    const clampedLow = computeAutoZoomMiniMapViewport({
      position: { x: 0, y: 0, z: 0, yawDeg: 0 },
      widthPx: 360,
      heightPx: 360,
      coordinateTransform: SYNTHETIC_TRANSFORM,
      previousZoom: 10.0,
    });
    expect(clampedLow.zoom).toBeGreaterThanOrEqual(MIN_MINIMAP_ZOOM);

    const clampedHigh = computeAutoZoomMiniMapViewport({
      position: { x: 0, y: 0, z: 0, yawDeg: 0 },
      widthPx: 360,
      heightPx: 360,
      coordinateTransform: SYNTHETIC_TRANSFORM,
      previousZoom: 22.0,
    });
    expect(clampedHigh.zoom).toBeLessThanOrEqual(MAX_MINIMAP_ZOOM);
  });

  test("経路未設定時でも roadGraph 上の前方 220m 以内の次数 3 交差点を検知してズームアウトする", () => {
    const graphNear: RoadGraph = {
      schemaVersion: 1,
      nodes: [
        { id: "s", x: 0, y: 0, z: 0, layerId: "road" },
        { id: "j", x: 0, y: 0, z: 200, layerId: "road" },
        { id: "n", x: 0, y: 0, z: 320, layerId: "road" },
        { id: "e", x: 90, y: 0, z: 200, layerId: "road" },
      ],
      edges: [
        { id: "e1", from: "s", to: "j", lengthM: 200, layerId: "road" },
        { id: "e2", from: "j", to: "n", lengthM: 120, layerId: "road" },
        { id: "e3", from: "j", to: "e", lengthM: 90, layerId: "road" },
      ],
    };
    const graphFarOnly: RoadGraph = {
      schemaVersion: 1,
      nodes: [
        { id: "s", x: 0, y: 0, z: 0, layerId: "road" },
        { id: "j", x: 0, y: 0, z: 260, layerId: "road" },
        { id: "n", x: 0, y: 0, z: 360, layerId: "road" },
        { id: "e", x: 90, y: 0, z: 260, layerId: "road" },
      ],
      edges: [
        { id: "e1", from: "s", to: "j", lengthM: 260, layerId: "road" },
        { id: "e2", from: "j", to: "n", lengthM: 100, layerId: "road" },
        { id: "e3", from: "j", to: "e", lengthM: 90, layerId: "road" },
      ],
    };

    const vpWithJunction = computeAutoZoomMiniMapViewport({
      position: { x: 0, y: 0, z: 0, yawDeg: 0 },
      widthPx: 360,
      heightPx: 360,
      coordinateTransform: SYNTHETIC_TRANSFORM,
      roadGraph: graphNear,
    });
    const vpFar = computeAutoZoomMiniMapViewport({
      position: { x: 0, y: 0, z: 0, yawDeg: 0 },
      widthPx: 360,
      heightPx: 360,
      coordinateTransform: SYNTHETIC_TRANSFORM,
      roadGraph: graphFarOnly,
    });
    const vpNone = computeAutoZoomMiniMapViewport({
      position: { x: 0, y: 0, z: 0, yawDeg: 0 },
      widthPx: 360,
      heightPx: 360,
      coordinateTransform: SYNTHETIC_TRANSFORM,
    });

    expect(vpWithJunction.zoom).toBeLessThan(vpNone.zoom);
    expect(Math.abs(vpFar.zoom - vpNone.zoom)).toBeLessThan(1e-6);
  });

  test("DOM 非存在環境で描画関数が null を安全に返し、公開テーマ・関数が揃っている", () => {
    const vp = computeAutoZoomMiniMapViewport({
      position: { x: 0, y: 0, z: 0, yawDeg: 0 },
      widthPx: 360,
      heightPx: 360,
      coordinateTransform: SYNTHETIC_TRANSFORM,
    });

    expect(DEFAULT_VR_MINIMAP_THEME).toEqual({
      bgSurface: "#0b1220",
      outlineColor: "#334155",
      primaryColor: "#38bdf8",
      onSurfaceColor: "#f8fafc",
    });
    expect(typeof renderMapCanvasFrame).toBe("function");
    expect(renderNavigationMiniMapDataUrl({ viewport: vp, layers: [] })).toBe(
      null,
    );
    expect(renderNavigationMiniMapPngBase64({ viewport: vp, layers: [] })).toBe(
      null,
    );
    expect(() => clearMiniMapCanvasCache()).not.toThrow();
  });
});

interface RecordedStroke {
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly globalAlpha: number;
  readonly lineCap: string;
  readonly lineDash: readonly number[];
}

function createRecordingCanvasContext(initialAlpha = 1): {
  ctx: CanvasRenderingContext2D;
  strokes: RecordedStroke[];
  getCurrentDash: () => readonly number[];
} {
  const strokes: RecordedStroke[] = [];
  let currentDash: number[] = [];
  const stateStack: Array<{
    strokeStyle: string;
    lineWidth: number;
    globalAlpha: number;
    lineCap: string;
    lineDash: number[];
  }> = [];

  const mock = {
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    globalAlpha: initialAlpha,
    lineCap: "butt",
    lineJoin: "miter",
    font: "12px sans-serif",
    textAlign: "left",
    textBaseline: "alphabetic",
    save() {
      stateStack.push({
        strokeStyle: mock.strokeStyle,
        lineWidth: mock.lineWidth,
        globalAlpha: mock.globalAlpha,
        lineCap: mock.lineCap,
        lineDash: [...currentDash],
      });
    },
    restore() {
      const prev = stateStack.pop();
      if (!prev) return;
      mock.strokeStyle = prev.strokeStyle;
      mock.lineWidth = prev.lineWidth;
      mock.globalAlpha = prev.globalAlpha;
      mock.lineCap = prev.lineCap;
      currentDash = prev.lineDash;
    },
    setLineDash(segments: number[]) {
      currentDash = [...segments];
    },
    getLineDash() {
      return [...currentDash];
    },
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    rect() {},
    fill() {},
    fillRect() {},
    clearRect() {},
    translate() {},
    rotate() {},
    scale() {},
    setTransform() {},
    measureText(text: string) {
      return { width: text.length * 8 };
    },
    fillText() {},
    strokeText() {},
    stroke() {
      strokes.push({
        strokeStyle: mock.strokeStyle,
        lineWidth: mock.lineWidth,
        globalAlpha: mock.globalAlpha,
        lineCap: mock.lineCap,
        lineDash: [...currentDash],
      });
    },
  };

  return {
    ctx: mock as unknown as CanvasRenderingContext2D,
    strokes,
    getCurrentDash: () => [...currentDash],
  };
}

describe("vrMiniMap: レイヤー絞り込み・Raw RGBA 出力・公開エントリ", () => {
  test("filterMiniMapLayers が building / plaza / road / railway を保持し POI 等の大量レイヤーを除外する", () => {
    const makeLayer = (
      id: string,
      category: MapLayerSource["entry"]["category"],
    ): MapLayerSource => ({
      entry: { id, name: id, category, url: `/${id}.geojson` },
      visible: true,
      collection: { type: "FeatureCollection", features: [] },
    });

    const layers: MapLayerSource[] = [
      makeLayer("l-building", "building"),
      makeLayer("l-plaza", "plaza"),
      makeLayer("l-road", "road"),
      makeLayer("l-railway", "railway"),
      makeLayer("l-bus-stop", "bus-stop"),
      makeLayer("l-bus-route", "bus-route"),
      makeLayer("l-public", "public"),
      makeLayer("l-tourism", "tourism"),
      makeLayer("l-shop", "shop"),
      makeLayer("l-landmark", "landmark"),
      makeLayer("l-custom", "custom"),
    ];

    const filtered = filterMiniMapLayers(layers);
    expect(filtered.map((layer) => layer.entry.id)).toEqual([
      "l-building",
      "l-plaza",
      "l-road",
      "l-railway",
    ]);
    expect(rootFilterMiniMapLayers).toBe(filterMiniMapLayers);
    expect(rootRenderNavigationMiniMapRgba).toBe(renderNavigationMiniMapRgba);
  });

  test("renderNavigationMiniMapRgba が toDataURL 非経由で byteOffset 対応の独立 RGBA コピーを返し、POI を除外する", () => {
    clearMiniMapCanvasCache();
    const origDocument = globalThis.document;
    const vp = computeAutoZoomMiniMapViewport({
      position: { x: 0, y: 0, z: 0, yawDeg: 0 },
      widthPx: 2,
      heightPx: 2,
      coordinateTransform: SYNTHETIC_TRANSFORM,
    });

    expect(renderNavigationMiniMapRgba({ viewport: vp, layers: [] })).toBe(
      null,
    );

    const backingBuffer = new Uint8ClampedArray(20);
    // 先頭 4 バイトはダミーとし、byteOffset = 4 のビューを返す
    const offsetView = backingBuffer.subarray(4, 20);
    offsetView.set([
      11, 22, 33, 255, 44, 55, 66, 255, 77, 88, 99, 255, 100, 110, 120, 255,
    ]);

    let toDataUrlCalled = 0;
    let fillCount = 0;
    let getImageDataCalls = 0;
    let createdCount = 0;
    const base = createRecordingCanvasContext(1);
    const mockCtx = {
      ...(base.ctx as unknown as Record<string, unknown>),
      fill() {
        fillCount += 1;
      },
      getImageData: () => {
        getImageDataCalls += 1;
        if (getImageDataCalls === 2) {
          throw new Error("SecurityError: tainted canvas");
        }
        return { data: offsetView, width: 2, height: 2 };
      },
    };

    (globalThis as { document?: unknown }).document = {
      createElement: () => {
        createdCount += 1;
        return {
          width: 0,
          height: 0,
          getContext: () => mockCtx,
          toDataURL: () => {
            toDataUrlCalled += 1;
            return "data:image/png;base64,AAAA";
          },
        };
      },
    };

    try {
      const shopLayer: MapLayerSource = {
        entry: {
          id: "shop",
          name: "店舗",
          category: "shop",
          url: "/shop.geojson",
        },
        visible: true,
        collection: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: { type: "Point", coordinates: [139.0, 35.0] },
              properties: { name: "対象外店舗" },
            },
          ],
        },
      };

      const result = renderNavigationMiniMapRgba({
        viewport: vp,
        layers: [shopLayer],
      });
      expect(result).not.toBeNull();
      expect(toDataUrlCalled).toBe(0);
      expect(fillCount).toBe(0);
      expect(result!.width).toBe(2);
      expect(result!.height).toBe(2);
      expect(result!.zoom).toBe(vp.zoom);
      expect(result!.aheadDistanceM).toBeGreaterThan(0);
      expect(result!.rgba).toHaveLength(16);
      expect([...result!.rgba.slice(0, 4)]).toEqual([11, 22, 33, 255]);

      // 元バッファを書き換えても返却済みコピーは影響を受けない
      offsetView[0] = 250;
      expect(result!.rgba[0]).toBe(11);

      // 2回目: getImageData 例外でキャッシュ破棄 → 3回目で再生成される
      expect(
        renderNavigationMiniMapRgba({ viewport: vp, layers: [] }),
      ).toBeNull();
      expect(
        renderNavigationMiniMapRgba({ viewport: vp, layers: [] }),
      ).not.toBeNull();
      expect(createdCount).toBe(2);
    } finally {
      (globalThis as { document?: unknown }).document = origDocument;
      clearMiniMapCanvasCache();
    }
  });

  test("同一 RoadGraph 参照の繰り返し評価で次数キャッシュが安定動作する", () => {
    const graph: RoadGraph = {
      schemaVersion: 1,
      nodes: [
        { id: "s", x: 0, y: 0, z: 0, layerId: "road" },
        { id: "j", x: 0, y: 0, z: 180, layerId: "road" },
        { id: "n", x: 0, y: 0, z: 300, layerId: "road" },
        { id: "e", x: 80, y: 0, z: 180, layerId: "road" },
      ],
      edges: [
        { id: "e1", from: "s", to: "j", lengthM: 180, layerId: "road" },
        { id: "e2", from: "j", to: "n", lengthM: 120, layerId: "road" },
        { id: "e3", from: "j", to: "e", lengthM: 80, layerId: "road" },
      ],
    };
    const first = computeAutoZoomMiniMapViewport({
      position: { x: 0, y: 0, z: 0, yawDeg: 0 },
      widthPx: 360,
      heightPx: 360,
      coordinateTransform: SYNTHETIC_TRANSFORM,
      roadGraph: graph,
    });
    const second = computeAutoZoomMiniMapViewport({
      position: { x: 0, y: 0, z: 0, yawDeg: 0 },
      widthPx: 360,
      heightPx: 360,
      coordinateTransform: SYNTHETIC_TRANSFORM,
      roadGraph: graph,
    });
    expect(second).toEqual(first);
  });
});
