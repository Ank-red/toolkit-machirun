import { describe, expect, test } from "bun:test";
import { unprojectScreenToGeo } from "../src/core/geo.ts";
import {
  computeViewportGeoBounds,
  DEFAULT_VIEWPORT_PAD_PX,
  getFeatureGeoBounds,
  intersectsGeoBounds,
} from "../src/core/mapCanvasBounds.ts";
import {
  CanvasLabelQueue,
  LABEL_PRIORITY,
  MAP_FONT_FAMILY,
} from "../src/core/mapCanvasLabels.ts";
import { renderMapCanvasFrame } from "../src/core/mapCanvasRenderer.ts";
import { DEFAULT_VR_MINIMAP_THEME } from "../src/core/vrMiniMap.ts";

import type {
  MapFeature,
  MapFeatureCollection,
  MapLayerSource,
  MapViewport,
} from "../src/core/types.ts";

function createCountingCanvasContext(): {
  ctx: CanvasRenderingContext2D;
  counts: {
    stroke: number;
    fill: number;
    measureText: number;
    fillText: number;
  };
  strokeColors: string[];
  fillColors: string[];
} {
  const counts = {
    stroke: 0,
    fill: 0,
    measureText: 0,
    fillText: 0,
  };
  const strokeColors: string[] = [];
  const fillColors: string[] = [];

  const mock = {
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    globalAlpha: 1,
    lineCap: "butt",
    lineJoin: "miter",
    font: "12px sans-serif",
    textAlign: "left",
    textBaseline: "alphabetic",
    save() {},
    restore() {},
    setLineDash() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    rect() {},
    fill() {
      counts.fill += 1;
      fillColors.push(mock.fillStyle);
    },
    fillRect() {},
    clearRect() {},
    translate() {},
    rotate() {},
    scale() {},
    setTransform() {},
    stroke() {
      counts.stroke += 1;
      strokeColors.push(mock.strokeStyle);
    },
    measureText(text: string) {
      counts.measureText += 1;
      return { width: text.length * 8 };
    },
    fillText() {
      counts.fillText += 1;
    },
    strokeText() {},
  };

  return {
    ctx: mock as unknown as CanvasRenderingContext2D,
    counts,
    strokeColors,
    fillColors,
  };
}

describe("mapCanvasBounds: 地理 AABB 算出・キャッシュ・交差判定", () => {
  test("Point / MultiPoint / LineString / MultiLineString / Polygon / MultiPolygon を算出し WeakMap キャッシュする", () => {
    const point: MapFeature = {
      type: "Feature",
      geometry: { type: "Point", coordinates: [139.5, 35.5] },
      properties: {},
    };
    const multiPoint = {
      type: "Feature",
      geometry: {
        type: "MultiPoint",
        coordinates: [
          [139.1, 35.2],
          [139.8, 35.9],
        ],
      },
      properties: {},
    } as unknown as MapFeature;
    const line: MapFeature = {
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [139.0, 35.0],
          [139.3, 35.4],
          [139.2, 35.1],
        ],
      },
      properties: {},
    };
    const multiLine: MapFeature = {
      type: "Feature",
      geometry: {
        type: "MultiLineString",
        coordinates: [
          [
            [138.9, 34.8],
            [139.0, 34.9],
          ],
          [
            [139.4, 35.3],
            [139.6, 35.6],
          ],
        ],
      },
      properties: {},
    };
    const polygon: MapFeature = {
      type: "Feature",
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [139.0, 35.0],
            [139.2, 35.0],
            [139.2, 35.2],
            [139.0, 35.2],
            [139.0, 35.0],
          ],
        ],
      },
      properties: {},
    };
    const multiPolygon = {
      type: "Feature",
      geometry: {
        type: "MultiPolygon",
        coordinates: [
          [
            [
              [138.5, 34.5],
              [138.6, 34.5],
              [138.6, 34.6],
              [138.5, 34.5],
            ],
          ],
          [
            [
              [139.7, 35.7],
              [139.9, 35.7],
              [139.9, 35.8],
              [139.7, 35.7],
            ],
          ],
        ],
      },
      properties: {},
    } as unknown as MapFeature;

    const firstPointBounds = getFeatureGeoBounds(point);
    const secondPointBounds = getFeatureGeoBounds(point);
    expect(firstPointBounds).toEqual({
      minLon: 139.5,
      minLat: 35.5,
      maxLon: 139.5,
      maxLat: 35.5,
    });
    expect(secondPointBounds).toBe(firstPointBounds);

    expect(getFeatureGeoBounds(multiPoint)).toEqual({
      minLon: 139.1,
      minLat: 35.2,
      maxLon: 139.8,
      maxLat: 35.9,
    });
    expect(getFeatureGeoBounds(line)).toEqual({
      minLon: 139.0,
      minLat: 35.0,
      maxLon: 139.3,
      maxLat: 35.4,
    });
    expect(getFeatureGeoBounds(multiLine)).toEqual({
      minLon: 138.9,
      minLat: 34.8,
      maxLon: 139.6,
      maxLat: 35.6,
    });
    expect(getFeatureGeoBounds(polygon)).toEqual({
      minLon: 139.0,
      minLat: 35.0,
      maxLon: 139.2,
      maxLat: 35.2,
    });
    expect(getFeatureGeoBounds(multiPolygon)).toEqual({
      minLon: 138.5,
      minLat: 34.5,
      maxLon: 139.9,
      maxLat: 35.8,
    });
  });

  test("有効座標が存在しない場合は null を返してキャッシュする", () => {
    const emptyLine: MapFeature = {
      type: "Feature",
      geometry: { type: "LineString", coordinates: [] },
      properties: {},
    };
    const invalidPoint: MapFeature = {
      type: "Feature",
      geometry: { type: "Point", coordinates: [Number.NaN, 35.0] },
      properties: {},
    };
    expect(getFeatureGeoBounds(emptyLine)).toBeNull();
    expect(getFeatureGeoBounds(emptyLine)).toBeNull();
    expect(getFeatureGeoBounds(invalidPoint)).toBeNull();
  });

  test("computeViewportGeoBounds が回転・既定余白48px・反経度線・極小ズームを正しく扱う", () => {
    expect(DEFAULT_VIEWPORT_PAD_PX).toBe(48);

    const vp: MapViewport = {
      center: { lon: 139.0, lat: 35.0 },
      zoom: 14,
      widthPx: 400,
      heightPx: 300,
      bearingDeg: 45,
    };
    const bounds = computeViewportGeoBounds(vp, 400, 300);
    const corners = [
      unprojectScreenToGeo({ x: -48, y: -48 }, vp),
      unprojectScreenToGeo({ x: 448, y: -48 }, vp),
      unprojectScreenToGeo({ x: 448, y: 348 }, vp),
      unprojectScreenToGeo({ x: -48, y: 348 }, vp),
    ];
    for (const c of corners) {
      expect(bounds.minLon).toBeLessThanOrEqual(c.lon + 1e-12);
      expect(bounds.maxLon).toBeGreaterThanOrEqual(c.lon - 1e-12);
      expect(bounds.minLat).toBeLessThanOrEqual(c.lat + 1e-12);
      expect(bounds.maxLat).toBeGreaterThanOrEqual(c.lat - 1e-12);
    }

    const paddedTight = computeViewportGeoBounds(vp, 400, 300, -20);
    const paddedZero = computeViewportGeoBounds(vp, 400, 300, 0);
    expect(paddedTight).toEqual(paddedZero);

    // 反経度線またぎは全経度へフォールバックする
    const datelineBounds = computeViewportGeoBounds(
      {
        center: { lon: 179.99, lat: 0 },
        zoom: 10,
        widthPx: 400,
        heightPx: 300,
      },
      400,
      300,
    );
    expect(datelineBounds.minLon).toBe(-180);
    expect(datelineBounds.maxLon).toBe(180);

    // 極小ズームでは全地球境界へ安全にフォールバックする
    const worldBounds = computeViewportGeoBounds(
      {
        center: { lon: 0, lat: 0 },
        zoom: 0,
        widthPx: 800,
        heightPx: 600,
      },
      800,
      600,
    );
    expect(worldBounds.minLon).toBe(-180);
    expect(worldBounds.maxLon).toBe(180);
  });

  test("intersectsGeoBounds が交差・境界接触・非交差を判定する", () => {
    const base = { minLon: 139.0, minLat: 35.0, maxLon: 139.2, maxLat: 35.2 };
    expect(
      intersectsGeoBounds(base, {
        minLon: 139.1,
        minLat: 35.1,
        maxLon: 139.3,
        maxLat: 35.3,
      }),
    ).toBe(true);
    expect(
      intersectsGeoBounds(base, {
        minLon: 139.2,
        minLat: 35.2,
        maxLon: 139.4,
        maxLat: 35.4,
      }),
    ).toBe(true);
    expect(
      intersectsGeoBounds(base, {
        minLon: 139.21,
        minLat: 35.0,
        maxLon: 139.4,
        maxLat: 35.2,
      }),
    ).toBe(false);
  });
});

describe("CanvasLabelQueue: 画面外プリカリング", () => {
  test("add() と flush() の双方で余白 140px 外のラベルを measureText 前にスキップする", () => {
    const queue = new CanvasLabelQueue(360, 360);
    const makeCandidate = (text: string, x: number, y: number) => ({
      text,
      x,
      y,
      align: "center" as const,
      baseline: "middle" as const,
      priority: LABEL_PRIORITY.poi,
      font: `11px ${MAP_FONT_FAMILY}`,
      textColor: "#ffffff",
      haloColor: "#000000",
      haloWidth: 3,
    });

    // 境界内（x = 180, y = 180）と余白ちょうど（x = 500, y = -140）は候補に残る
    queue.add(makeCandidate("画面内", 180, 180));
    queue.add(makeCandidate("余白境界", 500, -140));
    // 余白 140px 超（画面外）は add() で除外される
    queue.add(makeCandidate("左外", -141, 180));
    queue.add(makeCandidate("右外", 501, 180));
    queue.add(makeCandidate("上外", 180, -141));
    queue.add(makeCandidate("下外", 180, 501));

    const { ctx, counts } = createCountingCanvasContext();
    const drawn = queue.flush(ctx, 360, 360);
    expect(drawn).toBe(1);
    // add() 時点で 4 件除外済みのため measureText は残った 2 件分のみ呼ばれる
    expect(counts.measureText).toBe(2);

    // 寸法未指定コンストラクタでも flush() の measureText 前にスキップされる
    const unprefiltered = new CanvasLabelQueue();
    unprefiltered.add(makeCandidate("中央", 180, 180));
    unprefiltered.add(makeCandidate("遠方", 999, 180));
    const { ctx: ctx2, counts: counts2 } = createCountingCanvasContext();
    const drawn2 = unprefiltered.flush(ctx2, 360, 360);
    expect(drawn2).toBe(1);
    expect(counts2.measureText).toBe(1);
  });
});

describe("mapCanvasRenderer: 空間カリングと道路キャッシュ再利用", () => {
  test("ビューポート外の建物・道路・POIをスキップし、道路キャッシュ下でも色と選択変更を反映する", () => {
    const roadCollection: MapFeatureCollection = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          id: "road-in",
          geometry: {
            type: "LineString",
            coordinates: [
              [139.0, 35.0],
              [139.001, 35.0],
            ],
          },
          properties: { roadClass: "arterial" },
        },
        {
          type: "Feature",
          id: "road-out",
          geometry: {
            type: "LineString",
            coordinates: [
              [140.0, 36.0],
              [140.01, 36.0],
            ],
          },
          properties: { roadClass: "arterial", color: "#ff0000" },
        },
      ],
    };

    const buildingLayer: MapLayerSource = {
      entry: {
        id: "buildings",
        name: "建物",
        category: "building",
        url: "/b.geojson",
      },
      visible: true,
      collection: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            id: "b-in",
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [139.0, 35.0],
                  [139.0005, 35.0],
                  [139.0005, 35.0005],
                  [139.0, 35.0005],
                  [139.0, 35.0],
                ],
              ],
            },
            properties: {},
          },
          {
            type: "Feature",
            id: "b-out",
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [140.0, 36.0],
                  [140.001, 36.0],
                  [140.001, 36.001],
                  [140.0, 36.001],
                  [140.0, 36.0],
                ],
              ],
            },
            properties: {},
          },
        ],
      },
    };

    const poiLayer: MapLayerSource = {
      entry: {
        id: "pois",
        name: "施設",
        category: "shop",
        url: "/p.geojson",
      },
      visible: true,
      collection: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            id: "p-in",
            geometry: { type: "Point", coordinates: [139.0, 35.0] },
            properties: { name: "近場店舗" },
          },
          {
            type: "Feature",
            id: "p-out",
            geometry: { type: "Point", coordinates: [140.0, 36.0] },
            properties: { name: "遠方店舗" },
          },
        ],
      },
    };

    const viewport: MapViewport = {
      center: { lon: 139.0005, lat: 35.0 },
      zoom: 16,
      widthPx: 360,
      heightPx: 360,
    };

    const roadLayerBlue: MapLayerSource = {
      entry: {
        id: "roads",
        name: "道路",
        category: "road",
        url: "/r.geojson",
        color: "#0088ff",
      },
      visible: true,
      collection: roadCollection,
    };

    const first = createCountingCanvasContext();
    renderMapCanvasFrame({
      ctx: first.ctx,
      viewport,
      theme: DEFAULT_VR_MINIMAP_THEME,
      background: { kind: "none" },
      layers: [buildingLayer, roadLayerBlue, poiLayer],
      selectedFeature: null,
      routePlan: null,
      position: null,
      getBackgroundImage: () => null,
      getTileImage: () => null,
    });

    // 建物1（fill=1）、POI1（fill=1）のみ塗られる
    expect(first.counts.fill).toBe(2);
    // 画面外道路（#ff0000）は casing / core とも描画されない
    expect(first.strokeColors.includes("#ff0000")).toBe(false);
    expect(first.strokeColors.includes("#0088ff")).toBe(true);
    // 画面外 POI ラベルは measureText されない
    expect(first.counts.measureText).toBe(1);

    // 同一 collection を再利用してもレイヤー色変更と選択ハイライトが正しく反映される
    const roadLayerGreen: MapLayerSource = {
      ...roadLayerBlue,
      entry: { ...roadLayerBlue.entry, color: "#00cc44" },
    };
    const second = createCountingCanvasContext();
    renderMapCanvasFrame({
      ctx: second.ctx,
      viewport,
      theme: DEFAULT_VR_MINIMAP_THEME,
      background: { kind: "none" },
      layers: [roadLayerGreen],
      selectedFeature: roadCollection.features[0]!,
      selectedLayerId: "roads",
      routePlan: null,
      position: null,
      getBackgroundImage: () => null,
      getTileImage: () => null,
    });
    expect(second.strokeColors.includes("#00cc44")).toBe(true);
    expect(
      second.strokeColors.includes(DEFAULT_VR_MINIMAP_THEME.primaryColor),
    ).toBe(true);
    expect(second.strokeColors.includes("#ff0000")).toBe(false);
  });

  test("plaza ポリゴンはダーク／ライトテーマに応じた舗装面トーンで描画される", () => {
    const plazaLayer: MapLayerSource = {
      entry: {
        id: "plazas",
        name: "広場・ロータリー",
        category: "plaza",
        url: "/plaza.geojson",
      },
      visible: true,
      collection: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            id: "plaza-1",
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [139.0, 35.0],
                  [139.0005, 35.0],
                  [139.0005, 35.0005],
                  [139.0, 35.0005],
                  [139.0, 35.0],
                ],
              ],
            },
            properties: {},
          },
        ],
      },
    };
    const viewport: MapViewport = {
      center: { lon: 139.0002, lat: 35.0002 },
      zoom: 16,
      widthPx: 360,
      heightPx: 360,
    };

    const dark = createCountingCanvasContext();
    renderMapCanvasFrame({
      ctx: dark.ctx,
      viewport,
      theme: { ...DEFAULT_VR_MINIMAP_THEME, bgSurface: "#121212" },
      background: { kind: "none" },
      layers: [plazaLayer],
      selectedFeature: null,
      routePlan: null,
      position: null,
      getBackgroundImage: () => null,
      getTileImage: () => null,
    });
    expect(dark.fillColors).toContain("rgba(120, 144, 156, 0.24)");
    expect(dark.strokeColors).toContain("#78909c");

    const light = createCountingCanvasContext();
    renderMapCanvasFrame({
      ctx: light.ctx,
      viewport,
      theme: { ...DEFAULT_VR_MINIMAP_THEME, bgSurface: "#ffffff" },
      background: { kind: "none" },
      layers: [plazaLayer],
      selectedFeature: null,
      routePlan: null,
      position: null,
      getBackgroundImage: () => null,
      getTileImage: () => null,
    });
    expect(light.fillColors).toContain("rgba(176, 190, 197, 0.45)");
    expect(light.strokeColors).toContain("#78909c");
  });
});
