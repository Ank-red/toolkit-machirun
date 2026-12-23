import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { projectGeoToScreen } from "../src/core/geo.ts";
import {
  basemapToBackgroundConfig,
  normalizeMapManifest,
  resolveActiveBasemapId,
  searchMapFeatures,
} from "../src/core/layers.ts";
import {
  computeOverzoomTileCrop,
  drawMapBackground,
  getParentTileCoord,
} from "../src/core/mapCanvasBackground.ts";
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
import type { CanvasImageCacheEntry } from "../src/core/mapCanvasBackground.ts";
import type {
  GeoBounds,
  MapLayerSource,
  MapViewport,
} from "../src/core/types.ts";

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

function makeFakeLoadedImage(width = 256, height = 256): CanvasImageCacheEntry {
  return {
    image: {
      width,
      height,
      naturalWidth: width,
      naturalHeight: height,
    } as unknown as HTMLImageElement,
    status: "loaded",
  };
}

describe("license: MPL-2.0 単一ライセンス化確認", () => {
  test("package.json と LICENSE が MPL-2.0 単一であり旧ライセンスファイルが存在しない", () => {
    const pkg = JSON.parse(
      readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"),
    ) as { license: string; files: string[] };
    expect(pkg.license).toBe("MPL-2.0");
    expect(pkg.files).toContain("LICENSE");
    expect(pkg.files).not.toContain("LICENSE-MPL-2.0");
    expect(pkg.files).not.toContain("LICENSE-GPL-3.0");

    const licenseText = readFileSync(
      path.join(ROOT_DIR, "LICENSE"),
      "utf8",
    ).replace(/\r\n/g, "\n");
    expect(licenseText).toContain("Mozilla Public License Version 2.0");
    expect(licenseText).toContain("held to be\nunenforceable");
    expect(licenseText).not.toContain("GPL-3.0-only");

    expect(existsSync(path.join(ROOT_DIR, "LICENSE-MPL-2.0"))).toBe(false);
    expect(existsSync(path.join(ROOT_DIR, "LICENSE-GPL-3.0"))).toBe(false);
  });
});

describe("basemaps: 正規化・URL 検証・背景変換", () => {
  test("vector / xyz (.avif/.webp/.png, {-y}) / image を正規化し defaultBasemapId を解決する", () => {
    const manifest = normalizeMapManifest(
      {
        schemaVersion: 2,
        generatedAt: "2026-12-22T00:00:00Z",
        layers: [],
        defaultBasemapId: "aerial-avif",
        basemaps: [
          {
            id: "vector-base",
            label: "標準地図",
            kind: "vector",
          },
          {
            id: "aerial-avif",
            label: "航空写真 AVIF",
            kind: "xyz",
            url: "./tiles/{z}/{x}/{y}.avif?v=1",
            minZoom: 10,
            maxZoom: 20,
            maxNativeZoom: 16,
            opacity: 0.9,
            attribution: "Sample Imagery",
          },
          {
            id: "tms-webp",
            label: "航空写真 WebP",
            kind: "xyz",
            url: "https://cdn.example/{z}/{x}/{-y}.webp",
            isDefault: true,
          },
          {
            id: "preview-png",
            label: "先行画像",
            kind: "image",
            url: "https://cdn.example/overview.png",
            bounds: { minLon: 135, minLat: 35, maxLon: 135.1, maxLat: 35.1 },
            opacity: 0.75,
          },
        ],
      },
      { manifestUrl: "https://maps.example/data/manifest.json" },
    );

    expect(manifest.basemaps).toHaveLength(4);
    expect(manifest.defaultBasemapId).toBe("aerial-avif");
    expect(manifest.basemaps?.[1]?.url).toBe(
      "https://maps.example/data/tiles/{z}/{x}/{y}.avif?v=1",
    );
    expect(manifest.basemaps?.[1]?.maxNativeZoom).toBe(16);

    expect(resolveActiveBasemapId(manifest.basemaps ?? [], "")).toBe(
      "tms-webp",
    );
    expect(resolveActiveBasemapId(manifest.basemaps ?? [], "aerial-avif")).toBe(
      "aerial-avif",
    );

    const xyzConfig = basemapToBackgroundConfig(manifest.basemaps?.[1]);
    expect(xyzConfig.kind).toBe("xyz");
    if (xyzConfig.kind === "xyz") {
      expect(xyzConfig.maxNativeZoom).toBe(16);
      expect(xyzConfig.opacity).toBe(0.9);
    }

    const imageConfig = basemapToBackgroundConfig(manifest.basemaps?.[3]);
    expect(imageConfig.kind).toBe("image");
    if (imageConfig.kind === "image") {
      expect(imageConfig.opacity).toBe(0.75);
      expect(imageConfig.bounds.maxLon).toBe(135.1);
    }

    expect(basemapToBackgroundConfig(manifest.basemaps?.[0])).toEqual({
      kind: "none",
    });
  });

  test("危険スキーム・SVG・拡張子不正・プレースホルダ欠落・重複 ID を拒否する", () => {
    const invalidCases = [
      [
        {
          id: "a",
          label: "危険",
          kind: "image",
          url: "javascript:alert(1)",
          bounds: { minLon: 135, minLat: 35, maxLon: 135.1, maxLat: 35.1 },
        },
      ],
      [
        {
          id: "a",
          label: "SVG",
          kind: "image",
          url: "https://cdn.example/map.svg",
        },
      ],
      [
        {
          id: "a",
          label: "HTMLタイル",
          kind: "xyz",
          url: "https://cdn.example/{z}/{x}/{y}.html",
        },
      ],
      [
        {
          id: "a",
          label: "プレースホルダ欠落",
          kind: "xyz",
          url: "https://cdn.example/tiles/static.avif",
        },
      ],
      [
        { id: "dup", label: "1", kind: "vector" },
        { id: "dup", label: "2", kind: "vector" },
      ],
    ];

    for (const basemaps of invalidCases) {
      expect(() =>
        normalizeMapManifest({
          schemaVersion: 2,
          generatedAt: "2026-12-22T00:00:00Z",
          layers: [],
          basemaps,
        }),
      ).toThrow();
    }
  });

  test("kind=image で bounds 欠落・不正な場合は Fail-Closed で除外し、変換も none を返す", () => {
    const manifest = normalizeMapManifest({
      schemaVersion: 2,
      generatedAt: "2026-12-23T00:00:00Z",
      layers: [],
      defaultBasemapId: "img-missing-bounds",
      basemaps: [
        {
          id: "img-missing-bounds",
          label: "範囲欠落画像",
          kind: "image",
          url: "https://cdn.example/missing.png",
        },
        {
          id: "img-inverted-bounds",
          label: "範囲逆転画像",
          kind: "image",
          url: "https://cdn.example/inverted.png",
          bounds: { minLon: 136, minLat: 35, maxLon: 135, maxLat: 36 },
        },
        {
          id: "img-valid",
          label: "有効画像",
          kind: "image",
          url: "https://cdn.example/valid.webp",
          bounds: { minLon: 135, minLat: 35, maxLon: 135.1, maxLat: 35.1 },
        },
      ],
    });

    expect(manifest.basemaps?.map((b) => b.id)).toEqual(["img-valid"]);
    expect(manifest.defaultBasemapId).toBeUndefined();

    expect(
      basemapToBackgroundConfig({
        id: "img-no-bounds",
        label: "範囲なし",
        kind: "image",
        url: "https://cdn.example/no-bounds.png",
      }),
    ).toEqual({ kind: "none" });
    expect(
      basemapToBackgroundConfig({
        id: "img-bad-bounds",
        label: "不正範囲",
        kind: "image",
        url: "https://cdn.example/bad-bounds.png",
        bounds: { minLon: 135, minLat: 36, maxLon: 135.1, maxLat: 35 },
      }),
    ).toEqual({ kind: "none" });
  });
});

describe("mapCanvasBackground: Overzoom 切り抜き算出・フォールバック・単一画像", () => {
  test("getParentTileCoord と computeOverzoomTileCrop が子タイル矩形を正確に算出する", () => {
    const target = { z: 18, x: 5, y: 7 };
    const parent = getParentTileCoord(target, 16);
    expect(parent).toEqual({ z: 16, x: 1, y: 1 });

    // scale = 4, offsetX = 5 - 4 = 1, offsetY = 7 - 4 = 3, sw = sh = 64
    expect(computeOverzoomTileCrop(target, parent!, 256, 256)).toEqual({
      sx: 64,
      sy: 192,
      sw: 64,
      sh: 64,
    });
    expect(
      computeOverzoomTileCrop(target, { z: 16, x: 0, y: 0 }, 256, 256),
    ).toBeNull();
  });

  test("maxNativeZoom 超過時は親タイルを 9 引数 drawImage で切り抜き拡大描画する", () => {
    const vp: MapViewport = {
      center: { lon: 135.0, lat: 35.0 },
      zoom: 18,
      widthPx: 256,
      heightPx: 256,
    };
    const requestedUrls: string[] = [];
    const loadedParent = makeFakeLoadedImage(256, 256);
    const rec = createRecordingCtx();

    drawMapBackground({
      ctx: rec.ctx,
      viewport: vp,
      theme: DEFAULT_VR_MINIMAP_THEME,
      background: {
        kind: "xyz",
        tileUrlTemplate: "https://cdn.example/{z}/{x}/{y}.avif",
        minZoom: 10,
        maxZoom: 20,
        maxNativeZoom: 16,
        opacity: 0.8,
      },
      getBackgroundImage: () => null,
      getTileImage: (url) => {
        requestedUrls.push(url);
        return url.includes("/16/") ? loadedParent : null;
      },
    });

    expect(requestedUrls.length).toBeGreaterThan(0);
    expect(requestedUrls.every((u) => u.includes("/16/"))).toBe(true);
    expect(rec.drawImageCalls.length).toBeGreaterThan(0);
    expect(rec.drawImageCalls[0]).toHaveLength(9);
    expect(rec.alphas[0]).toBeCloseTo(0.8, 5);
  });

  test("通常ズームでタイル取得エラー時はキャッシュ済み親タイルへフォールバックする", () => {
    const vp: MapViewport = {
      center: { lon: 135.0, lat: 35.0 },
      zoom: 15,
      widthPx: 256,
      heightPx: 256,
    };
    const loadedParent = makeFakeLoadedImage(256, 256);
    const rec = createRecordingCtx();

    drawMapBackground({
      ctx: rec.ctx,
      viewport: vp,
      theme: DEFAULT_VR_MINIMAP_THEME,
      background: {
        kind: "xyz",
        tileUrlTemplate: "https://cdn.example/{z}/{x}/{y}.webp",
        minZoom: 10,
        maxZoom: 18,
      },
      getBackgroundImage: () => null,
      getTileImage: () => ({
        image: {} as HTMLImageElement,
        status: "error",
      }),
      peekTileImage: (url) => (url.includes("/14/") ? loadedParent : null),
    });

    expect(rec.drawImageCalls.length).toBeGreaterThan(0);
    expect(rec.drawImageCalls[0]).toHaveLength(9);
  });

  test("単一画像背景（.avif/.webp/.png）が緯度方向ストリップ分割で Mercator 位置・opacity を反映して描画される", () => {
    const bounds: GeoBounds = {
      minLon: 135.0,
      minLat: 35.0,
      maxLon: 135.1,
      maxLat: 35.1,
    };
    const vp: MapViewport = {
      center: { lon: 135.05, lat: 35.05 },
      zoom: 12,
      widthPx: 500,
      heightPx: 500,
    };
    const rec = createRecordingCtx();
    drawMapBackground({
      ctx: rec.ctx,
      viewport: vp,
      theme: DEFAULT_VR_MINIMAP_THEME,
      background: {
        kind: "image",
        imageUrl: "https://cdn.example/base.avif",
        bounds,
        opacity: 0.6,
      },
      getBackgroundImage: () => makeFakeLoadedImage(512, 512),
      getTileImage: () => null,
    });

    // latSpan = 0.1 -> ceil(0.1 * 200) = 20 ストリップ（9 引数 drawImage）
    expect(rec.drawImageCalls.length).toBe(20);
    expect(rec.drawImageCalls.every((args) => args.length === 9)).toBe(true);
    expect(rec.alphas.every((a) => Math.abs(a - 0.6) < 1e-5)).toBe(true);

    // 各ストリップの上下境界が隙間なく連続し、元画像高さ 512 を完全に覆うこと
    const first = rec.drawImageCalls[0] as number[];
    const last = rec.drawImageCalls[rec.drawImageCalls.length - 1] as number[];
    const nw = projectGeoToScreen(
      { lon: bounds.minLon, lat: bounds.maxLat },
      vp,
    );
    const se = projectGeoToScreen(
      { lon: bounds.maxLon, lat: bounds.minLat },
      vp,
    );
    expect(first[2]).toBe(0);
    expect(last[2]! + last[4]!).toBeCloseTo(512, 6);
    expect(first[6]).toBeCloseTo(nw.y, 6);
    expect(last[6]! + last[8]!).toBeCloseTo(se.y, 6);

    for (let i = 1; i < rec.drawImageCalls.length; i += 1) {
      const prev = rec.drawImageCalls[i - 1] as number[];
      const curr = rec.drawImageCalls[i] as number[];
      expect(curr[6]).toBeCloseTo(prev[6]! + prev[8]!, 6);
    }

    // 中央ストリップ境界が等緯度（maxLat - 0.05 = 35.05°）の Mercator 投影 Y と一致すること
    const mid = rec.drawImageCalls[10] as number[];
    const expectedMidY = projectGeoToScreen({ lon: 135.05, lat: 35.05 }, vp).y;
    expect(mid[6]).toBeCloseTo(expectedMidY, 6);

    // naturalWidth/naturalHeight なし・width/height のみのモックでも描画される
    const widthOnlyRec = createRecordingCtx();
    drawMapBackground({
      ctx: widthOnlyRec.ctx,
      viewport: vp,
      theme: DEFAULT_VR_MINIMAP_THEME,
      background: {
        kind: "image",
        imageUrl: "https://cdn.example/width-only.png",
        bounds,
      },
      getBackgroundImage: () => ({
        image: { width: 256, height: 256 } as unknown as HTMLImageElement,
        status: "loaded",
      }),
      getTileImage: () => null,
    });
    expect(widthOnlyRec.drawImageCalls.length).toBe(20);

    // 画像サイズ 0 の場合は drawImage を呼ばずに安全にスキップ／フォールバックする
    const zeroRec = createRecordingCtx();
    drawMapBackground({
      ctx: zeroRec.ctx,
      viewport: vp,
      theme: DEFAULT_VR_MINIMAP_THEME,
      background: {
        kind: "image",
        imageUrl: "https://cdn.example/zero.png",
        bounds,
      },
      getBackgroundImage: () => makeFakeLoadedImage(0, 0),
      getTileImage: () => null,
    });
    expect(zeroRec.drawImageCalls).toHaveLength(0);
  });
});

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
    const minZ = computeEffectiveMinZoom(1, AREA_BOUNDS, 800, 600, 256, 20);
    expect(minZ).toBeGreaterThan(10);
    expect(minZ).toBeLessThan(16);

    const smallerViewportMinZ = computeEffectiveMinZoom(
      1,
      AREA_BOUNDS,
      400,
      300,
      256,
      20,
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
      path.join(ROOT_DIR, "src", "components", "MapCanvas.svelte"),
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
