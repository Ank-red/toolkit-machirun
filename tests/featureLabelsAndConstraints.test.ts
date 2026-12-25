import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { searchMapFeatures } from "../src/core/layers.ts";
import {
  clampCenterToMaxBounds,
  computeEffectiveMinZoom,
  computeFitBoundsViewport,
} from "../src/core/mapCanvasBounds.ts";
import {
  FACILITY_LABEL_TIER_SPECS,
  LABEL_PRIORITY,
  resolveFacilityLabelTier,
} from "../src/core/mapCanvasLabels.ts";
import { renderMapCanvasFrame } from "../src/core/mapCanvasRenderer.ts";
import { buildRoadGraphFromGeoJson } from "../src/core/routing.ts";
import { DEFAULT_VR_MINIMAP_THEME } from "../src/core/vrMiniMap.ts";
import type { GeoBounds, MapLayerSource } from "../src/core/types.ts";

const ROOT_DIR = path.resolve(import.meta.dir, "..");

function createRecordingCtx() {
  const drawImageCalls: unknown[][] = [];
  const dashCalls: (readonly number[])[] = [];
  const strokeColors: string[] = [];
  const drawnTexts: string[] = [];
  const alphas: number[] = [];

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
    setLineDash(pattern: readonly number[]) {
      dashCalls.push([...pattern]);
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
    stroke() {
      strokeColors.push(mock.strokeStyle);
    },
    strokeRect() {},
    measureText(text: string) {
      return { width: text.length * 8 };
    },
    fillText(text: string) {
      drawnTexts.push(text);
    },
    strokeText() {},
    drawImage(...args: unknown[]) {
      alphas.push(mock.globalAlpha);
      drawImageCalls.push(args);
    },
  };

  return {
    ctx: mock as unknown as CanvasRenderingContext2D,
    drawImageCalls,
    dashCalls,
    strokeColors,
    drawnTexts,
    alphas,
  };
}

describe("railway: 経路除外・交互破線軌道描画", () => {
  test("buildRoadGraphFromGeoJson は category/featureKind=railway を完全に除外する", () => {
    const graph = buildRoadGraphFromGeoJson([
      {
        layerId: "mixed",
        collection: {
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
              properties: { name: "一般道" },
            },
            {
              type: "Feature",
              geometry: {
                type: "LineString",
                coordinates: [
                  [0, 10, 0],
                  [100, 10, 0],
                ],
              },
              properties: { name: "本線鉄道", category: "railway" },
            },
            {
              type: "Feature",
              geometry: {
                type: "LineString",
                coordinates: [
                  [0, 20, 0],
                  [100, 20, 0],
                ],
              },
              properties: { name: "支線鉄道", featureKind: "railway" },
            },
          ],
        },
      },
    ]);

    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0]?.name).toBe("一般道");
  });

  test("鉄道線は道路白枠塗りとは別パスの交互破線軌道スタイルで描画される", () => {
    const layers: MapLayerSource[] = [
      {
        entry: {
          id: "rail-layer",
          name: "鉄道路線",
          category: "railway",
          url: "/rail.geojson",
          color: "#263238",
        },
        visible: true,
        collection: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              id: "r1",
              geometry: {
                type: "LineString",
                coordinates: [
                  [135.0, 35.0],
                  [135.01, 35.0],
                ],
              },
              properties: { name: "サンプル本線" },
            },
          ],
        },
      },
    ];
    const rec = createRecordingCtx();
    renderMapCanvasFrame({
      ctx: rec.ctx,
      viewport: {
        center: { lon: 135.005, lat: 35.0 },
        zoom: 14,
        widthPx: 400,
        heightPx: 400,
      },
      theme: DEFAULT_VR_MINIMAP_THEME,
      background: { kind: "none" },
      layers,
      selectedFeature: null,
      routePlan: null,
      position: null,
      getBackgroundImage: () => null,
      getTileImage: () => null,
    });

    expect(rec.dashCalls.some((p) => p.length === 2 && p[0] === 8)).toBe(true);
    expect(rec.strokeColors).toContain("#ffffff");
    expect(rec.strokeColors).toContain("#263238");
  });
});

describe("bounds/constraints: 動的最小ズーム・領域クランプ・視点保持構造", () => {
  const AREA_BOUNDS: GeoBounds = {
    minLon: 135.0,
    minLat: 35.0,
    maxLon: 135.04,
    maxLat: 35.03,
  };

  test("computeEffectiveMinZoom が領域サイズと画面サイズに応じた下限ズームを算出する", () => {
    const minZ = computeEffectiveMinZoom(
      1,
      AREA_BOUNDS,
      { widthPx: 800, heightPx: 600 },
      { tileSize: 256, maxZoom: 20 },
    );
    expect(minZ).toBeGreaterThan(10);
    expect(minZ).toBeLessThan(16);

    const smallerViewportMinZ = computeEffectiveMinZoom(
      1,
      AREA_BOUNDS,
      { widthPx: 400, heightPx: 300 },
      { tileSize: 256, maxZoom: 20 },
    );
    expect(smallerViewportMinZ).toBeLessThan(minZ);
  });

  test("clampCenterToMaxBounds が領域外へ大きく離れた中心座標を余白付き境界内へ収める", () => {
    const clamped = clampCenterToMaxBounds(
      { lon: 140.0, lat: 30.0 },
      AREA_BOUNDS,
      0.15,
    );
    expect(clamped.lon).toBeCloseTo(135.04 + 0.04 * 0.15, 6);
    expect(clamped.lat).toBeCloseTo(35.0 - 0.03 * 0.15, 6);

    const fitted = computeFitBoundsViewport(AREA_BOUNDS, 800, 600, {
      paddingPx: 24,
      minZoom: 1,
      maxZoom: 20,
    });
    expect(fitted).not.toBeNull();
    expect(fitted!.center.lon).toBeCloseTo(135.02, 4);
    expect(fitted!.center.lat).toBeCloseTo(35.015, 4);
  });

  test("MapCanvas.svelte が north-up 時に yawDeg を読まず、layers 更新で視点をリセットしない", () => {
    const source = readFileSync(
      path.join(ROOT_DIR, "dist", "components", "MapCanvas.svelte"),
      "utf8",
    );
    expect(source).toContain("bearingDeg = 0;");
    expect(source).toContain("export function fitToBounds");
    const northUpGuardIdx = source.indexOf('if (mode === "north-up")');
    const yawReadIdx = source.indexOf(
      "const yaw = position?.yawDeg;",
      northUpGuardIdx,
    );
    expect(northUpGuardIdx).toBeGreaterThan(-1);
    expect(yawReadIdx).toBeGreaterThan(northUpGuardIdx);
  });
});

describe("search & smart labels: 検索品質向上とズーム連動施設表示ティア", () => {
  const searchLayers: MapLayerSource[] = [
    {
      entry: {
        id: "public",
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
            id: "city-hall",
            geometry: { type: "Point", coordinates: [135.0, 35.0] },
            properties: {
              name: "中央市役所",
              aliases: ["しやくしょ"],
              tags: ["行政", "窓口"],
            },
          },
          {
            type: "Feature",
            id: "north-station",
            geometry: { type: "Point", coordinates: [135.002, 35.0] },
            properties: {
              name: "北ターミナル駅",
              tags: ["鉄道", "乗換"],
              description: "北部エリアの主要鉄道駅です。",
            },
          },
        ],
      },
    },
    {
      entry: {
        id: "shops",
        name: "店舗",
        category: "shop",
        url: "/shops.geojson",
      },
      visible: true,
      collection: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            id: "shop-bakery",
            geometry: { type: "Point", coordinates: [135.001, 35.001] },
            properties: {
              name: "サンライズベーカリー",
              reading: "さんらいずべーかりー",
              tags: ["パン", "朝食"],
            },
          },
          {
            type: "Feature",
            id: "shop-center",
            geometry: { type: "Point", coordinates: [135.003, 35.0005] },
            properties: {
              name: "中央カフェ",
            },
          },
          {
            type: "Feature",
            id: "stop-detail",
            geometry: { type: "Point", coordinates: [135.0015, 34.999] },
            properties: {
              name: "一丁目停留所",
              category: "bus-stop",
            },
          },
        ],
      },
    },
  ];

  test("ひらがな／カタカナ統一・空白 AND 検索・別名・タグ・重要施設ブーストが機能する", () => {
    // カタカナとひらがなの相互一致
    expect(
      searchMapFeatures(searchLayers, { query: "さんらいず べーかりー" }).map(
        (r) => r.feature.id,
      ),
    ).toEqual(["shop-bakery"]);

    // 空白区切り AND 検索（名前 + タグ）
    expect(
      searchMapFeatures(searchLayers, { query: "北 鉄道" }).map(
        (r) => r.feature.id,
      ),
    ).toEqual(["north-station"]);

    // 別名一致
    expect(
      searchMapFeatures(searchLayers, { query: "シヤクショ" }).map(
        (r) => r.feature.id,
      ),
    ).toEqual(["city-hall"]);

    // 同レベル前方一致「中央」では重要施設（公共施設＋市役所）が一般店舗より上位
    const ranked = searchMapFeatures(searchLayers, { query: "中央" });
    expect(ranked[0]?.feature.id).toBe("city-hall");
    expect(ranked[1]?.feature.id).toBe("shop-center");
  });

  test("resolveFacilityLabelTier と renderMapCanvasFrame がズーム連動で主要→一般→詳細の順にラベルを表示する", () => {
    expect(
      resolveFacilityLabelTier("public", { name: "中央市役所" }).tier,
    ).toBe("major");
    expect(resolveFacilityLabelTier("shop", { name: "街角店舗" }).tier).toBe(
      "standard",
    );
    expect(
      resolveFacilityLabelTier("bus-stop", { name: "一丁目停留所" }).tier,
    ).toBe("detail");
    expect(LABEL_PRIORITY.majorPoi).toBeGreaterThan(LABEL_PRIORITY.poi);
    expect(FACILITY_LABEL_TIER_SPECS.major.minZoom).toBeLessThan(
      FACILITY_LABEL_TIER_SPECS.standard.minZoom,
    );

    const lowZoomRec = createRecordingCtx();
    renderMapCanvasFrame({
      ctx: lowZoomRec.ctx,
      viewport: {
        center: { lon: 135.001, lat: 35.0 },
        zoom: 11,
        widthPx: 800,
        heightPx: 600,
      },
      theme: DEFAULT_VR_MINIMAP_THEME,
      background: { kind: "none" },
      layers: searchLayers,
      selectedFeature: null,
      routePlan: null,
      position: null,
      getBackgroundImage: () => null,
      getTileImage: () => null,
    });
    expect(lowZoomRec.drawnTexts).toContain("中央市役所");
    expect(lowZoomRec.drawnTexts).not.toContain("サンライズベーカリー");
    expect(lowZoomRec.drawnTexts).not.toContain("一丁目停留所");

    const highZoomRec = createRecordingCtx();
    renderMapCanvasFrame({
      ctx: highZoomRec.ctx,
      viewport: {
        center: { lon: 135.001, lat: 35.0 },
        zoom: 16,
        widthPx: 1400,
        heightPx: 600,
      },
      theme: DEFAULT_VR_MINIMAP_THEME,
      background: { kind: "none" },
      layers: searchLayers,
      selectedFeature: null,
      routePlan: null,
      position: null,
      getBackgroundImage: () => null,
      getTileImage: () => null,
    });
    expect(highZoomRec.drawnTexts).toContain("中央市役所");
    expect(highZoomRec.drawnTexts).toContain("サンライズベーカリー");
    expect(highZoomRec.drawnTexts).toContain("一丁目停留所");
  });
});
