<script lang="ts">
  import type {
    GeoPoint,
    MapBackgroundConfig,
    MapFeatureCollection,
    MapFeatureHit,
    MapLayerSource,
    PositionSample,
    RouteEndpointOption,
    RoutePlan,
    WorldCoordinateTransform,
  } from "./core/types.ts";
  import {
    buildRoadGraphFromGeoJson,
    evaluateRouteProgress,
    findRoute,
    worldToGeo,
  } from "./index.ts";
  import {
    MapCanvas,
    MapFeatureSheet,
    MapLayerPanel,
    MapRoutePanel,
  } from "./svelte.ts";

  const SAMPLE_TRANSFORM: WorldCoordinateTransform = {
    originX: 0,
    originZ: 0,
    originLon: 0,
    originLat: 0,
    metersPerDegreeLon: 111_320,
    metersPerDegreeLat: 110_574,
  };

  const toGeo = (x: number, z: number): [number, number] => {
    const g = worldToGeo({ x, y: 0, z }, SAMPLE_TRANSFORM);
    return [g.lon, g.lat];
  };

  const SAMPLE_ROAD_COLLECTION_WORLD: MapFeatureCollection = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        id: "road-main",
        geometry: {
          type: "LineString",
          coordinates: [
            [-200, 0, 0],
            [0, 0, 0],
            [200, 0, 0],
          ],
        },
        properties: { name: "東西サンプル通り", category: "road" },
      },
      {
        type: "Feature",
        id: "road-cross",
        geometry: {
          type: "LineString",
          coordinates: [
            [0, -150, 0],
            [0, 0, 0],
            [0, 150, 0],
          ],
        },
        properties: { name: "南北サンプル通り", category: "road" },
      },
    ],
  };

  const SAMPLE_ROAD_GRAPH = buildRoadGraphFromGeoJson([
    { layerId: "roads", collection: SAMPLE_ROAD_COLLECTION_WORLD },
  ]);

  const INITIAL_LAYERS: MapLayerSource[] = [
    {
      entry: {
        id: "roads",
        name: "サンプル道路網",
        category: "road",
        url: "/sample/roads.geojson",
        defaultVisible: true,
      },
      collection: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            id: "road-main-geo",
            geometry: {
              type: "LineString",
              coordinates: [toGeo(-200, 0), toGeo(0, 0), toGeo(200, 0)],
            },
            properties: { name: "東西サンプル通り", category: "road" },
          },
          {
            type: "Feature",
            id: "road-cross-geo",
            geometry: {
              type: "LineString",
              coordinates: [toGeo(0, -150), toGeo(0, 0), toGeo(0, 150)],
            },
            properties: { name: "南北サンプル通り", category: "road" },
          },
        ],
      },
      visible: true,
    },
    {
      entry: {
        id: "stops",
        name: "サンプル停留所",
        category: "bus-stop",
        url: "/sample/stops.geojson",
        defaultVisible: true,
      },
      collection: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            id: "stop-west",
            geometry: { type: "Point", coordinates: toGeo(-200, 0) },
            properties: {
              name: "西側停留所",
              category: "bus-stop",
              description: "合成テスト用の西端停留所です。",
            },
          },
          {
            type: "Feature",
            id: "stop-center",
            geometry: { type: "Point", coordinates: toGeo(0, 0) },
            properties: {
              name: "中央交差点",
              category: "landmark",
              description: "東西線と南北線の合流地点です。",
            },
          },
          {
            type: "Feature",
            id: "stop-north",
            geometry: { type: "Point", coordinates: toGeo(0, 150) },
            properties: {
              name: "北側停留所",
              category: "bus-stop",
              description: "合成テスト用の北端停留所です。",
            },
          },
        ],
      },
      visible: true,
    },
    {
      entry: {
        id: "area",
        name: "サンプル広場",
        category: "public",
        url: "/sample/area.geojson",
        defaultVisible: true,
      },
      collection: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            id: "plaza-a",
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  toGeo(30, 30),
                  toGeo(110, 30),
                  toGeo(110, 90),
                  toGeo(30, 90),
                  toGeo(30, 30),
                ],
              ],
            },
            properties: {
              name: "中央広場",
              category: "public",
              description: "合成ポリゴン地物サンプルです。",
            },
          },
        ],
      },
      visible: true,
    },
  ];

  const ROUTE_NODES: readonly RouteEndpointOption[] =
    SAMPLE_ROAD_GRAPH.nodes.map((node) => ({
      id: node.id,
      label: `ノード ${node.id} (${Math.round(node.x)}, ${Math.round(node.z)})`,
    }));

  let layers = $state<MapLayerSource[]>(INITIAL_LAYERS);
  let background = $state<MapBackgroundConfig>({ kind: "none" });
  let center = $state<GeoPoint>({ lon: 0, lat: 0 });
  let zoom = $state(16);
  let selectedHit = $state<MapFeatureHit | null>(null);
  let startId = $state(ROUTE_NODES[0]?.id ?? "");
  let goalId = $state(ROUTE_NODES[ROUTE_NODES.length - 1]?.id ?? "");
  let routePlan = $state<RoutePlan | null>(null);
  const position = $state<PositionSample>({
    timestampMs: Date.now(),
    x: -100,
    y: 0,
    z: 0,
    yawDeg: 90,
    speedMps: 1.5,
    source: "simulator",
  });

  const progress = $derived(
    routePlan ? evaluateRouteProgress(position, routePlan) : null,
  );

  function toggleLayer(layerId: string, visible: boolean): void {
    layers = layers.map((layer) =>
      layer.entry.id === layerId ? { ...layer, visible } : layer,
    );
  }

  function handleFindRoute(from: string, to: string): void {
    routePlan = findRoute(SAMPLE_ROAD_GRAPH, from, to, {
      averageSpeedMps: 1.4,
    });
  }

  function toggleTheme(): void {
    document.body.classList.toggle("dark");
    document.body.classList.toggle("light");
  }
</script>

<header class="surface-container-low">
  <nav>
    <i>map</i>
    <h6 class="max">ANKRED Toolkit Machirun Playground</h6>
    <button type="button" class="border small" onclick={toggleTheme}>
      <i>contrast</i>
      <span>テーマ切替</span>
    </button>
  </nav>
</header>

<main class="responsive padding">
  <div class="playground-layout">
    <section>
      <div class="playground-map-box">
        <MapCanvas
          {layers}
          {background}
          coordinateTransform={SAMPLE_TRANSFORM}
          bind:center
          bind:zoom
          selectedFeature={selectedHit?.feature ?? null}
          {routePlan}
          {position}
          onSelectFeature={(hit) => (selectedHit = hit)}
        />
      </div>
      <div class="space"></div>
      <MapFeatureSheet hit={selectedHit} onClose={() => (selectedHit = null)} />
    </section>

    <aside>
      <MapLayerPanel
        {layers}
        {background}
        onToggleLayer={toggleLayer}
        onBackgroundChange={(next) => (background = next)}
      />
      <div class="space"></div>
      <MapRoutePanel
        nodes={ROUTE_NODES}
        bind:startId
        bind:goalId
        {routePlan}
        {progress}
        onFindRoute={handleFindRoute}
        onClearRoute={() => (routePlan = null)}
        onSelectStep={(step) => {
          center = worldToGeo(step.point, SAMPLE_TRANSFORM);
        }}
      />
    </aside>
  </div>
</main>
