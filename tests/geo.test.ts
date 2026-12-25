import { describe, expect, test } from "bun:test";
import {
  boundsIntersect,
  computeGeoBoundsFromFeatures,
  computeVisibleXyzTiles,
  geoToWorld,
  lonLatToWebMercatorTile,
  projectGeoToScreen,
  unprojectScreenToGeo,
  webMercatorTileToGeoBounds,
  worldToGeo,
} from "../src/core/geo.ts";
import { hitTestMapFeatures } from "../src/core/geoHitTest.ts";
import type {
  MapFeatureCollection,
  MapLayerSource,
  MapViewport,
  WorldCoordinateTransform,
} from "../src/core/types.ts";

const TRANSFORM: WorldCoordinateTransform = {
  originX: 100,
  originZ: -50,
  originLon: 139.75,
  originLat: 35.68,
  metersPerDegreeLon: 90_500,
  metersPerDegreeLat: 110_950,
  rotationDeg: 22.5,
  invertZ: true,
  originY: 12,
};

describe("geo: 座標変換", () => {
  test("worldToGeo と geoToWorld が回転・invertZ・originY 込みで可逆である", () => {
    const original = { x: 420.5, y: 27.25, z: -310.75 };
    const geo = worldToGeo(original, TRANSFORM);
    const restored = geoToWorld(geo, TRANSFORM);

    expect(restored.x).toBeCloseTo(original.x, 6);
    expect(restored.y).toBeCloseTo(original.y, 6);
    expect(restored.z).toBeCloseTo(original.z, 6);
  });

  test("不正な縮尺パラメータは例外を送出する", () => {
    expect(() =>
      worldToGeo({ x: 0, y: 0, z: 0 }, { ...TRANSFORM, metersPerDegreeLon: 0 }),
    ).toThrow();
  });

  test("projectGeoToScreen と unprojectScreenToGeo が可逆である", () => {
    const vp: MapViewport = {
      center: { lon: 139.75, lat: 35.68 },
      zoom: 15,
      widthPx: 1024,
      heightPx: 768,
    };
    const target = { lon: 139.7612, lat: 35.6874 };
    const screen = projectGeoToScreen(target, vp);
    const roundTrip = unprojectScreenToGeo(screen, vp);

    expect(roundTrip.lon).toBeCloseTo(target.lon, 6);
    expect(roundTrip.lat).toBeCloseTo(target.lat, 6);
  });
});

describe("geo: Web Mercator XYZ タイル", () => {
  test("タイル変換と境界算出が整合する", () => {
    const tile = lonLatToWebMercatorTile(139.75, 35.68, 12);
    const bounds = webMercatorTileToGeoBounds(tile.z, tile.x, tile.y);

    expect(139.75 >= bounds.minLon && 139.75 <= bounds.maxLon).toBe(true);
    expect(35.68 >= bounds.minLat && 35.68 <= bounds.maxLat).toBe(true);
    expect(boundsIntersect(bounds, bounds)).toBe(true);
  });

  test("computeVisibleXyzTiles が maxTiles 上限を守りズームを安全側へ落とす", () => {
    const vp: MapViewport = {
      center: { lon: 0, lat: 0 },
      zoom: 10,
      widthPx: 4096,
      heightPx: 4096,
    };
    const tiles = computeVisibleXyzTiles(vp, {
      tileUrlTemplate: "https://tiles.example/{z}/{x}/{y}.png",
      minZoom: 0,
      maxZoom: 12,
      maxTiles: 16,
    });

    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles.length).toBeLessThanOrEqual(16);
    expect(tiles[0]?.z).toBeLessThan(10);
    expect(tiles[0]?.url).toMatch(
      /^https:\/\/tiles\.example\/\d+\/\d+\/\d+\.png$/,
    );
  });

  test("bounds 外のビューポートではタイルを返さない", () => {
    const vp: MapViewport = {
      center: { lon: 100, lat: 20 },
      zoom: 12,
      widthPx: 800,
      heightPx: 600,
    };
    const tiles = computeVisibleXyzTiles(vp, {
      tileUrlTemplate: "https://tiles.example/{z}/{x}/{y}.png",
      minZoom: 0,
      maxZoom: 18,
      bounds: { minLon: -1, minLat: -1, maxLon: 1, maxLat: 1 },
    });
    expect(tiles).toHaveLength(0);
  });
});

describe("geo: 境界計算・当たり判定", () => {
  test("computeGeoBoundsFromFeatures が複数コレクションの包含境界を返す", () => {
    const c1: MapFeatureCollection = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: { type: "Point", coordinates: [-2, 3] },
          properties: {},
        },
      ],
    };
    const c2: MapFeatureCollection = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [1, -4],
              [5, 2],
            ],
          },
          properties: {},
        },
      ],
    };
    expect(computeGeoBoundsFromFeatures([c1, c2])).toEqual({
      minLon: -2,
      minLat: -4,
      maxLon: 5,
      maxLat: 3,
    });
    expect(computeGeoBoundsFromFeatures([])).toBeNull();
  });

  test("Point > LineString > Polygon の優先順で当たり判定する", () => {
    const vp: MapViewport = {
      center: { lon: 0, lat: 0 },
      zoom: 14,
      widthPx: 800,
      heightPx: 600,
    };
    const layers: MapLayerSource[] = [
      {
        entry: {
          id: "poly",
          name: "区域",
          category: "public",
          url: "/poly.geojson",
          zIndex: 10,
        },
        visible: true,
        collection: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              id: "p-area",
              geometry: {
                type: "Polygon",
                coordinates: [
                  [
                    [-0.01, -0.01],
                    [0.01, -0.01],
                    [0.01, 0.01],
                    [-0.01, 0.01],
                    [-0.01, -0.01],
                  ],
                ],
              },
              properties: { name: "区域A" },
            },
          ],
        },
      },
      {
        entry: {
          id: "line",
          name: "路線",
          category: "road",
          url: "/line.geojson",
          zIndex: 20,
        },
        visible: true,
        collection: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              id: "l-main",
              geometry: {
                type: "LineString",
                coordinates: [
                  [-0.01, 0],
                  [0.01, 0],
                ],
              },
              properties: { name: "幹線" },
            },
          ],
        },
      },
      {
        entry: {
          id: "pt",
          name: "点",
          category: "bus-stop",
          url: "/pt.geojson",
          zIndex: 30,
        },
        visible: true,
        collection: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              id: "stop-1",
              geometry: { type: "Point", coordinates: [0, 0] },
              properties: { name: "中心点" },
            },
          ],
        },
      },
    ];

    const centerScreen = projectGeoToScreen({ lon: 0, lat: 0 }, vp);
    expect(hitTestMapFeatures(centerScreen, layers, vp)?.feature.id).toBe(
      "stop-1",
    );

    const lineScreen = projectGeoToScreen({ lon: 0.005, lat: 0 }, vp);
    expect(hitTestMapFeatures(lineScreen, layers, vp)?.feature.id).toBe(
      "l-main",
    );

    const polyScreen = projectGeoToScreen({ lon: 0.005, lat: 0.005 }, vp);
    expect(hitTestMapFeatures(polyScreen, layers, vp)?.feature.id).toBe(
      "p-area",
    );
  });
});
