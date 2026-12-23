import { describe, expect, test } from "bun:test";
import {
  MAP_CATEGORY_SPECS,
  normalizeMapManifest,
  parseSafeGeoJson,
  resolveCategorySpec,
  validateMapAssetUrl,
} from "../src/core/layers.ts";

describe("layers: URL 安全検証", () => {
  test("許可スキームを通過させる", () => {
    expect(validateMapAssetUrl("https://example.com/map.geojson")).toBe(
      "https://example.com/map.geojson",
    );
    expect(validateMapAssetUrl("/data/roads.geojson")).toBe(
      "/data/roads.geojson",
    );
    expect(validateMapAssetUrl("blob:https://example.com/abc-123")).toBe(
      "blob:https://example.com/abc-123",
    );
    expect(validateMapAssetUrl("data:image/png;base64,iVBORw0KGgo=")).toBe(
      "data:image/png;base64,iVBORw0KGgo=",
    );
  });

  test("危険な URL・プロトコル相対・SVG data URI を拒否する", () => {
    expect(validateMapAssetUrl("javascript:alert(1)")).toBeNull();
    expect(
      validateMapAssetUrl("data:text/html,<script>alert(1)</script>"),
    ).toBeNull();
    expect(
      validateMapAssetUrl("data:image/svg+xml;base64,PHN2Zz4="),
    ).toBeNull();
    expect(validateMapAssetUrl("//evil.example/a.png")).toBeNull();
    expect(validateMapAssetUrl("http://insecure.example/tile.png")).toBeNull();
    expect(validateMapAssetUrl("/data/\u0000bad")).toBeNull();
  });
});

describe("layers: 安全な GeoJSON パース", () => {
  test("正当な FeatureCollection を解析できる", () => {
    const raw = JSON.stringify({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          id: "f1",
          geometry: { type: "Point", coordinates: [10, 20, 3] },
          properties: { name: "地点A", category: "landmark" },
        },
      ],
    });
    const parsed = parseSafeGeoJson(raw);
    expect(parsed.features).toHaveLength(1);
    expect(parsed.features[0]?.properties.name).toBe("地点A");
  });

  test("__proto__ / constructor / prototype を含む入力を拒否する", () => {
    expect(() =>
      parseSafeGeoJson(
        '{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[0,0]},"properties":{"__proto__":{"polluted":true}}}]}',
      ),
    ).toThrow();

    expect(() =>
      parseSafeGeoJson({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: { type: "Point", coordinates: [0, 0] },
            properties: { constructor: {} },
          },
        ],
      }),
    ).toThrow();
  });

  test("非有限座標（NaN / Infinity）および範囲外経緯度を拒否する", () => {
    expect(() =>
      parseSafeGeoJson({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: { type: "Point", coordinates: [Number.NaN, 0] },
            properties: {},
          },
        ],
      }),
    ).toThrow();

    expect(() =>
      parseSafeGeoJson(
        {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: { type: "Point", coordinates: [200, 0] },
              properties: {},
            },
          ],
        },
        { enforceLonLatBounds: true },
      ),
    ).toThrow();
  });
});

describe("layers: マニフェスト正規化とカテゴリ仕様", () => {
  test("v1 レガシー形式を resolveLegacyLayerMeta 注入で v2 へ変換する", () => {
    const manifest = normalizeMapManifest(
      {
        layers: ["sample_routes", { id: "sample_stops", visible: false }],
      },
      {
        legacyBaseUrl: "/maps",
        resolveLegacyLayerMeta: (id) =>
          id === "sample_routes"
            ? { name: "サンプル路線", category: "bus-route" }
            : { name: "サンプル停留所", category: "bus-stop" },
      },
    );

    expect(manifest.schemaVersion).toBe(2);
    expect(manifest.layers).toHaveLength(2);
    expect(manifest.layers[0]?.category).toBe("bus-route");
    expect(manifest.layers[0]?.url).toBe("/maps/sample_routes.geojson");
    expect(manifest.layers[1]?.defaultVisible).toBe(false);
  });

  test("v2 の worldBounds は有効値のみ保持し、不正値は無視して bounds と区別する", () => {
    const validWorldBounds = {
      minLon: 135.0,
      minLat: 35.0,
      maxLon: 135.2,
      maxLat: 35.2,
    };
    const featureBounds = {
      minLon: 135.05,
      minLat: 35.05,
      maxLon: 135.15,
      maxLat: 35.15,
    };
    const withValid = normalizeMapManifest({
      schemaVersion: 2,
      generatedAt: "2026-12-23T00:00:00Z",
      bounds: featureBounds,
      worldBounds: validWorldBounds,
      layers: [],
    });
    expect(withValid.bounds).toEqual(featureBounds);
    expect(withValid.worldBounds).toEqual(validWorldBounds);

    const withInvalid = normalizeMapManifest({
      schemaVersion: 2,
      generatedAt: "2026-12-23T00:00:00Z",
      bounds: featureBounds,
      worldBounds: {
        minLon: 135.2,
        minLat: 35.0,
        maxLon: 135.0,
        maxLat: 35.2,
      },
      layers: [],
    });
    expect(withInvalid.bounds).toEqual(featureBounds);
    expect(withInvalid.worldBounds).toBeUndefined();

    const withNaN = normalizeMapManifest({
      schemaVersion: 2,
      generatedAt: "2026-12-23T00:00:00Z",
      worldBounds: {
        minLon: Number.NaN,
        minLat: 35.0,
        maxLon: 135.1,
        maxLat: 35.1,
      },
      layers: [],
    });
    expect(withNaN.worldBounds).toBeUndefined();
  });

  test("v2 形式の危険 URL を拒否する", () => {
    expect(() =>
      normalizeMapManifest({
        schemaVersion: 2,
        generatedAt: "2026-12-20T00:00:00Z",
        layers: [
          {
            id: "bad",
            name: "不正",
            category: "custom",
            url: "javascript:void(0)",
          },
        ],
      }),
    ).toThrow();
  });

  test("全 11 カテゴリ仕様が定義され、広場・鉄道仕様と不明カテゴリの custom フォールバックが機能する", () => {
    expect(Object.keys(MAP_CATEGORY_SPECS)).toHaveLength(11);
    expect(MAP_CATEGORY_SPECS.building.zIndex).toBe(10);
    const plaza = resolveCategorySpec("plaza");
    expect(plaza.category).toBe("plaza");
    expect(plaza.label).toBe("広場・ロータリー");
    expect(plaza.defaultColor).toBe("#78909c");
    expect(plaza.lineWidth).toBe(1.5);
    expect(plaza.zIndex).toBe(15);
    expect(MAP_CATEGORY_SPECS.building.zIndex).toBeLessThan(plaza.zIndex);
    expect(plaza.zIndex).toBeLessThan(MAP_CATEGORY_SPECS.road.zIndex);
    expect(MAP_CATEGORY_SPECS.railway.dashPattern).toEqual([8, 8]);
    expect(resolveCategorySpec("railway").category).toBe("railway");
    expect(resolveCategorySpec("unknown").category).toBe("custom");
  });
});
