#!/usr/bin/env bun
/**
 * `@ankred/toolkit-machirun` 公開用 ESM・Svelte・型定義パッケージビルダー (`dist/`)
 *
 * `@ankred/toolkit-dev/svelteExports` の共通ビルダーへ委譲し、 Props 型は
 * `src/core/svelteComponentProps.ts` を単一正本として検証する。
 */

import path from "node:path";
import { verifyDistExportsSync } from "@ankred/toolkit-dev/packageVerify";
import { buildSvelteLibraryExports } from "@ankred/toolkit-dev/svelteExports";
import type {
  BuildSvelteExportsOptions,
  SvelteComponentExportSpec,
} from "@ankred/toolkit-dev/svelteExports";
import { compile, compileModule } from "svelte/compiler";

/** `buildToolkitMachirunExports` のオプション */
export type BuildExportsOptions = BuildSvelteExportsOptions;

const SVELTE_COMPONENT_SPECS: readonly SvelteComponentExportSpec[] = [
  {
    name: "MapCanvas",
    propsName: "MapCanvasProps",
    exportsType:
      "{ readonly fitToBounds: (bounds: GeoBounds, paddingPx?: number) => void }",
    extraComponentTypeImports: ["GeoBounds"],
    description:
      "HTML5 2D Canvas 地図コンポーネント（背景画像・XYZ タイル LRU/Overzoom・回転投影・GeoJSON・鉄道・経路・現在地）",
  },
  {
    name: "MapLayerPanel",
    propsName: "MapLayerPanelProps",
    description:
      "レイヤー表示切替・検索・背景（なし／画像／XYZ タイル）・データソース切替パネル",
  },
  {
    name: "MapFeatureSheet",
    propsName: "MapFeatureSheetProps",
    description: "選択地物の詳細情報・出発地／目的地指定シート",
  },
  {
    name: "MapRoutePanel",
    propsName: "MapRoutePanelProps",
    description:
      "出発地→目的地ルート探索・マルチモーダル切替・案内ステップ表示パネル",
  },
];

const SVELTE_ENTRY_EXTRA_DTS = `export type {
  GeoBounds,
  GeoPoint,
  MapBackgroundConfig,
  MapBasemapEntry,
  MapBasemapKind,
  MapDataSourceOption,
  MapFeature,
  MapFeatureHit,
  MapLayerSource,
  MapOrientationMode,
  MapSearchResult,
  MapViewport,
  PositionSample,
  PositionSnapshot,
  RouteEndpointOption,
  RouteGuidanceStep,
  RouteLeg,
  RoutePlan,
  RouteProgress,
  TravelMode,
  WorldCoordinateTransform,
} from "./core/types.js";`;

/** `src/` から公開用 `dist/`（純粋 ESM JS・TS 除去済み `.svelte`・`.d.ts`）を生成する */
export async function buildToolkitMachirunExports(
  rootDir: string = path.resolve(import.meta.dir, ".."),
  options: BuildExportsOptions = {},
): Promise<Record<string, string>> {
  return buildSvelteLibraryExports(
    {
      rootDir,
      packageLabel: "toolkit-machirun",
      compiler: { compile, compileModule },
      componentSpecs: SVELTE_COMPONENT_SPECS,
      propsSourceModule: "core/svelteComponentProps",
      svelteEntryExtraTypeImports: ["GeoBounds"],
      svelteEntryExtraDts: SVELTE_ENTRY_EXTRA_DTS,
      copyCssFiles: false,
    },
    options,
  );
}

if (import.meta.main) {
  const checkOnly = process.argv.slice(2).includes("--check");
  const rootDir = path.resolve(import.meta.dir, "..");
  try {
    if (checkOnly) {
      const expectedFiles = await buildToolkitMachirunExports(rootDir, {
        write: false,
        format: true,
      });
      verifyDistExportsSync({ rootDir, expectedFiles });
      console.log("✅ dist/ と src/ の公開成果物は完全に同期しています");
    } else {
      const outputs = await buildToolkitMachirunExports(rootDir);
      const count = Object.keys(outputs).length;
      console.log(
        `✅ 公開用パッケージ成果物を生成しました (dist/: ${count} ファイル)`,
      );
    }
  } catch (err) {
    console.error(
      `[build:exports][エラー] ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
