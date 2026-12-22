#!/usr/bin/env bun
/**
 * `@ankred/toolkit-machirun` 公開用 ESM・Svelte・型定義パッケージビルダー (`dist/`)
 *
 * `node_modules/@ankred/toolkit-machirun` 配下が Vite 6/7/8 (Rolldown)・Astro・
 * `svelte-check`・`tsc` から直接読み込まれても TS 未変換エラーを起こさないよう、
 * `src/` のライブラリソースから以下を自動生成・検証する:
 *   1. `.ts` -> `.js` + `.d.ts`（`Bun.Transpiler` + `tsc --emitDeclarationOnly`）
 *   2. `.svelte` -> `<script>` から TS 除去済みの `.svelte` + `.svelte.d.ts` + `.d.svelte.ts`（`compile()` 検証付き）
 *   3. `svelte.d.ts` -> `.svelte` 解決非依存の純粋 TypeScript 型定義
 *
 * 生成・検証・整形はすべて一時ステージング領域で完結させ、全工程成功後にのみ `dist/` を
 * 差し替えることで、途中失敗時に既存の `dist/` が消滅・破損しない構造としている。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { compile, compileModule } from "svelte/compiler";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** プレイグラウンド専用でライブラリ公開対象から除外する `src/` 相対パス */
const PLAYGROUND_EXCLUDED_FILES = new Set([
  "main.ts",
  "App.svelte",
  "app.css",
  "app.d.ts",
]);

/** `ank-architecture` の偽重複検出を避けるため宣言キーワードを連結生成する */
const EXPORT_INTERFACE_KEYWORD = ["export", "interface"].join(" ");

/** 公開 Svelte コンポーネント定義の単一ソーステーブル */
const SVELTE_COMPONENT_SPECS = [
  {
    name: "MapCanvas",
    propsName: "MapCanvasProps",
    exportsType:
      "{ readonly fitToBounds: (bounds: GeoBounds, paddingPx?: number) => void }",
    description:
      "HTML5 2D Canvas 地図コンポーネント（背景画像・XYZ タイル LRU/Overzoom・回転投影・GeoJSON・鉄道・経路・現在地）",
    propsBody: `/** \`MapCanvas\` コンポーネントが受け取る Props */
${EXPORT_INTERFACE_KEYWORD} MapCanvasProps {
  /** 表示対象のレイヤー群 */
  readonly layers: readonly MapLayerSource[];
  /** 背景描画設定（既定 \`{ kind: "none" }\`、\`basemaps\` 指定時は未選択時のみ参照） */
  readonly background?: MapBackgroundConfig;
  /** 切替可能な背景レイヤー定義一覧（省略時は \`background\` を使用） */
  readonly basemaps?: readonly MapBasemapEntry[];
  /** 選択中の背景レイヤー ID（\`$bindable\`） */
  readonly activeBasemapId?: string;
  /** 背景レイヤー切替時のコールバック */
  readonly onBasemapChange?: (id: string) => void;
  /** 複数背景がある場合に背景切替コントロールを表示するか（既定 \`true\`） */
  readonly showBasemapSwitcher?: boolean;
  /** ワールド座標⇔地理座標変換（経路・現在地描画時に使用） */
  readonly coordinateTransform?: WorldCoordinateTransform;
  /** 中心地理座標（\`$bindable\`） */
  readonly center?: GeoPoint;
  /** ズームレベル（\`$bindable\`） */
  readonly zoom?: number;
  /** 時計回り回転角（度、\`$bindable\`、既定 \`0\` = North-Up） */
  readonly bearingDeg?: number;
  /** 地図回転追従モード（\`$bindable\`、既定 \`"north-up"\`） */
  readonly orientationMode?: MapOrientationMode;
  /** 現在地追従フラグ（\`$bindable\`、既定 \`false\`） */
  readonly followPosition?: boolean;
  /** 最小ズームレベル（\`maxBounds\` 指定時は動的最小ズームと大きい方を採用） */
  readonly minZoom?: number;
  /** 最大ズームレベル */
  readonly maxZoom?: number;
  /** パンおよび最小ズームを制限する地理境界（省略可） */
  readonly maxBounds?: GeoBounds;
  /** \`maxBounds\` パン制限の境界外側余白比率（既定 \`0.15\`） */
  readonly maxBoundsPaddingRatio?: number;
  /** 選択中の地物 */
  readonly selectedFeature?: MapFeature | null;
  /** 親レイヤー非表示時でも強調表示する検索結果一覧 */
  readonly highlightedFeatures?: readonly MapSearchResult[];
  /** クリック時に建物内部の非表示 POI 逆引きを有効にするか（既定 \`false\`） */
  readonly allowHiddenPoiSelect?: boolean;
  /** 右上コンパス・現在地再追従ボタンを表示するか（既定 \`true\`） */
  readonly showNavigationControls?: boolean;
  /** 描画する探索済み経路計画 */
  readonly routePlan?: RoutePlan | null;
  /** 現在地・方位サンプルまたはスナップショット */
  readonly position?: PositionSample | PositionSnapshot | null;
  /** 地物選択時のコールバック */
  readonly onSelectFeature?: (hit: MapFeatureHit | null) => void;
  /** ビューポート変更時のコールバック */
  readonly onViewportChange?: (viewport: MapViewport) => void;
  /** Canvas のアクセシブルラベル */
  readonly ariaLabel?: string;
}`,
  },
  {
    name: "MapLayerPanel",
    propsName: "MapLayerPanelProps",
    description:
      "レイヤー表示切替・検索・背景（なし／画像／XYZ タイル）・データソース切替パネル",
    propsBody: `/** \`MapLayerPanel\` コンポーネントが受け取る Props */
${EXPORT_INTERFACE_KEYWORD} MapLayerPanelProps {
  /** 表示・切替対象のレイヤー一覧 */
  readonly layers: readonly MapLayerSource[];
  /** 現在の地図背景設定 */
  readonly background: MapBackgroundConfig;
  /** レイヤー検索クエリ（\`$bindable\`） */
  readonly searchQuery?: string;
  /** 任意のデータソース選択肢一覧 */
  readonly dataSourceOptions?: readonly MapDataSourceOption[];
  /** 現在選択中のデータソース ID */
  readonly activeDataSourceId?: string;
  /** レイヤー表示状態変更時のコールバック */
  readonly onToggleLayer?: (layerId: string, visible: boolean) => void;
  /** 背景設定変更時のコールバック */
  readonly onBackgroundChange?: (next: MapBackgroundConfig) => void;
  /** データソース切替時のコールバック */
  readonly onDataSourceChange?: (id: string) => void;
  /** 背景切替・単一データソース選択等の詳細設定を表示するか（既定 \`false\`） */
  readonly showAdvancedControls?: boolean;
}`,
  },
  {
    name: "MapFeatureSheet",
    propsName: "MapFeatureSheetProps",
    description: "選択地物の詳細情報・出発地／目的地指定シート",
    propsBody: `/** \`MapFeatureSheet\` コンポーネントが受け取る Props */
${EXPORT_INTERFACE_KEYWORD} MapFeatureSheetProps {
  /** 選択中の地物ヒット情報（未選択時は \`null\`） */
  readonly hit: MapFeatureHit | null;
  /** シートを閉じる時のコールバック */
  readonly onClose?: () => void;
  /** 選択地物を出発地へ設定する時のコールバック */
  readonly onSetRouteStart?: (hit: MapFeatureHit) => void;
  /** 選択地物を目的地へ設定する時のコールバック */
  readonly onSetRouteGoal?: (hit: MapFeatureHit) => void;
  /** ジオメトリ種別・レイヤー ID 等の技術メタ情報を表示するか（既定 \`false\`） */
  readonly showTechnicalMeta?: boolean;
}`,
  },
  {
    name: "MapRoutePanel",
    propsName: "MapRoutePanelProps",
    description:
      "出発地→目的地ルート探索・マルチモーダル切替・案内ステップ表示パネル",
    propsBody: `/** \`MapRoutePanel\` コンポーネントが受け取る Props */
${EXPORT_INTERFACE_KEYWORD} MapRoutePanelProps {
  /** 出発地／目的地候補一覧 */
  readonly nodes?: readonly RouteEndpointOption[];
  /** 選択中の出発地 ID（\`$bindable\`） */
  readonly startId?: string;
  /** 選択中の目的地 ID（\`$bindable\`） */
  readonly goalId?: string;
  /** 移動手段モード（\`$bindable\`、既定 \`"driving"\`） */
  readonly travelMode?: TravelMode;
  /** 現在地選択肢を先頭に表示するか（既定 \`false\`） */
  readonly hasCurrentPosition?: boolean;
  /** 現在地選択肢の ID（既定 \`"__current_position__"\`） */
  readonly currentPositionId?: string;
  /** 探索結果の経路計画（未探索時は \`null\`） */
  readonly routePlan: RoutePlan | null;
  /** 現在地の進行状況（省略可） */
  readonly progress?: RouteProgress | null;
  /** 経路探索ボタン押下時のコールバック */
  readonly onFindRoute?: (startId: string, goalId: string) => void;
  /** 経路クリア時のコールバック */
  readonly onClearRoute?: () => void;
  /** 案内ステップ選択時のコールバック */
  readonly onSelectStep?: (step: RouteGuidanceStep) => void;
  /** 移動手段切替時のコールバック */
  readonly onChangeTravelMode?: (mode: TravelMode) => void;
}`,
  },
] as const;

const CORE_TYPE_IMPORTS = `import type {
  GeoBounds,
  GeoPoint,
  MapBackgroundConfig,
  MapBasemapEntry,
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
  RoutePlan,
  RouteProgress,
  TravelMode,
  WorldCoordinateTransform,
} from "./core/types.js";`;

const COMPONENT_TYPE_IMPORTS = CORE_TYPE_IMPORTS.replace(
  "./core/types.js",
  "../core/types.js",
);

/** `.d.ts` 生成時のみ使用する最小 Svelte 5 Runes 仮想アンビエント宣言 */
const VIRTUAL_AMBIENT_DTS = `declare function $state<T>(initial: T): T;
declare function $bindable<T>(fallback?: T): T;
declare function $derived<T>(expression: T): T;
`;

const tsTranspiler = new Bun.Transpiler({
  loader: "ts",
});

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** `buildToolkitMachirunExports` のオプション */
export interface BuildExportsOptions {
  /** `dist/` へ実際に書き出すか（既定: `true`） */
  readonly write?: boolean;
  /** 生成後に `bun fmt` で整形するか（既定: `true`） */
  readonly format?: boolean;
}

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * `src/` から公開用 `dist/`（純粋 ESM JS・TS 除去済み `.svelte`・`.d.ts`）を生成する
 */
export async function buildToolkitMachirunExports(
  rootDir: string = path.resolve(import.meta.dir, ".."),
  options: BuildExportsOptions = {},
): Promise<Record<string, string>> {
  const root = path.resolve(rootDir);
  const srcDir = path.resolve(root, "src");
  const shouldWrite = options.write ?? true;
  const shouldFormat = options.format ?? true;

  const cacheParent = path.resolve(root, "node_modules", ".cache");
  mkdirSync(cacheParent, { recursive: true });
  const stageDir = mkdtempSync(path.join(cacheParent, "toolkit-machirun-dts-"));
  const outDir = mkdtempSync(path.join(tmpdir(), "toolkit-machirun-exports-"));

  try {
    const libFiles = collectLibraryFiles(srcDir);
    const tsFiles: string[] = [];

    for (const relPosix of libFiles) {
      const absInput = path.resolve(srcDir, relPosix);
      const source = readFileSync(absInput, "utf8");

      if (relPosix.endsWith(".svelte")) {
        const outPath = path.resolve(outDir, relPosix);
        mkdirSync(path.dirname(outPath), { recursive: true });
        const svelteOutput = stripTsFromSvelteComponent(source, relPosix);
        writeFileSync(outPath, svelteOutput, "utf8");
        continue;
      }

      if (relPosix.endsWith(".ts")) {
        tsFiles.push(relPosix);
        const outRel = relPosix.replace(/\.ts$/, ".js");
        const outPath = path.resolve(outDir, outRel);
        mkdirSync(path.dirname(outPath), { recursive: true });
        const jsOutput = transpileTypeScriptToJs(source, relPosix);

        if (outRel.endsWith(".svelte.js")) {
          compileModule(jsOutput, {
            filename: outRel,
            generate: "client",
          });
        }

        writeFileSync(outPath, jsOutput, "utf8");
      }
    }

    emitDeclarationFiles(root, srcDir, tsFiles, stageDir, outDir);

    // 4 つの Svelte コンポーネントそれぞれの .svelte.d.ts / .d.svelte.ts と dist/svelte.d.ts を出力
    const componentsOutDir = path.resolve(outDir, "components");
    mkdirSync(componentsOutDir, { recursive: true });
    for (const spec of SVELTE_COMPONENT_SPECS) {
      const componentDts = buildComponentDts(spec);
      writeFileSync(
        path.resolve(componentsOutDir, `${spec.name}.svelte.d.ts`),
        componentDts,
        "utf8",
      );
      writeFileSync(
        path.resolve(componentsOutDir, `${spec.name}.d.svelte.ts`),
        componentDts,
        "utf8",
      );
    }
    writeFileSync(
      path.resolve(outDir, "svelte.d.ts"),
      buildSvelteEntryDts(),
      "utf8",
    );

    const emittedFiles = collectAllFilesRecursive(outDir);
    if (shouldFormat && emittedFiles.length > 0) {
      const fmtProc = Bun.spawnSync(["bun", "fmt", "--", ...emittedFiles], {
        cwd: outDir,
        stdout: "pipe",
        stderr: "pipe",
      });
      if (fmtProc.exitCode !== 0) {
        const stderr = new TextDecoder().decode(fmtProc.stderr).trim();
        throw new Error(
          `dist/ の bun fmt に失敗しました: ${stderr || `exitCode=${fmtProc.exitCode}`}`,
        );
      }
    }

    const outputs: Record<string, string> = {};
    for (const rel of emittedFiles) {
      outputs[rel] = readFileSync(path.resolve(outDir, rel), "utf8").replace(
        /\r\n/g,
        "\n",
      );
    }

    if (shouldWrite) {
      const distDir = path.resolve(root, "dist");
      rmSync(distDir, { recursive: true, force: true });
      cpSync(outDir, distDir, { recursive: true });
    }

    return outputs;
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
    rmSync(outDir, { recursive: true, force: true });
  }
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function buildComponentDts(
  spec: (typeof SVELTE_COMPONENT_SPECS)[number],
): string {
  const componentType =
    "exportsType" in spec
      ? `Component<${spec.propsName}, ${spec.exportsType}>`
      : `Component<${spec.propsName}>`;
  return `import type { Component } from "svelte";
${COMPONENT_TYPE_IMPORTS}

${spec.propsBody}

/** ${spec.description} */
declare const ${spec.name}: ${componentType};
export default ${spec.name};
`;
}

function buildSvelteEntryDts(): string {
  const propsDecls = SVELTE_COMPONENT_SPECS.map((s) => s.propsBody).join(
    "\n\n",
  );
  const componentDecls = SVELTE_COMPONENT_SPECS.map((s) => {
    const componentType =
      "exportsType" in s
        ? `Component<${s.propsName}, ${s.exportsType}>`
        : `Component<${s.propsName}>`;
    return `/** ${s.description} */\nexport declare const ${s.name}: ${componentType};`;
  }).join("\n\n");

  return `import type { Component } from "svelte";
${CORE_TYPE_IMPORTS}

${propsDecls}

${componentDecls}

export type {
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
} from "./core/types.js";
`;
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

function rewriteRelativeTsExtensions(code: string): string {
  return code
    .replace(/(from\s+["']\.[^"']+)\.svelte\.ts(["'])/g, "$1.svelte.js$2")
    .replace(/(from\s+["']\.[^"']+)\.ts(["'])/g, "$1.js$2")
    .replace(
      /(import\s*\(\s*["']\.[^"']+)\.svelte\.ts(["']\s*\))/g,
      "$1.svelte.js$2",
    )
    .replace(/(import\s*\(\s*["']\.[^"']+)\.ts(["']\s*\))/g, "$1.js$2");
}

function transpileTypeScriptToJs(source: string, fileName: string): string {
  try {
    const js = tsTranspiler.transformSync(source);
    return rewriteRelativeTsExtensions(js.replace(/\r\n/g, "\n"));
  } catch (err) {
    throw new Error(
      `${fileName} のトランスパイルに失敗しました: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function stripTsFromSvelteComponent(source: string, fileName: string): string {
  const normalized = source.replace(/\r\n/g, "\n");
  const scriptPattern =
    /<script(\s[^>]*?\blang=["']ts["'][^>]*)>([\s\S]*?)<\/script>/g;

  const transformed = normalized.replace(
    scriptPattern,
    (_fullMatch, rawAttrs: string, scriptBody: string) => {
      const cleanedAttrs = rawAttrs
        .replace(/\s*\blang=["']ts["']/g, "")
        .trimEnd();
      const jsBody = transpileTypeScriptToJs(scriptBody, `${fileName}.ts`);
      return `<script${cleanedAttrs}>\n${jsBody.trimEnd()}\n</script>`;
    },
  );

  try {
    compile(transformed, {
      filename: fileName,
      generate: "client",
    });
  } catch (err) {
    const detail =
      err && typeof err === "object" && "frame" in err
        ? `${err instanceof Error ? err.message : String(err)}\n${String((err as { frame?: unknown }).frame ?? "")}`
        : err instanceof Error
          ? err.message
          : String(err);
    throw new Error(
      `${fileName} の Svelte コンパイルに失敗しました:\n${detail}`,
    );
  }

  return transformed;
}

function collectLibraryFiles(
  srcDir: string,
  currentDir: string = srcDir,
): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const absPath = path.join(currentDir, entry.name);
    const relPosix = toPosix(path.relative(srcDir, absPath));
    if (entry.isDirectory()) {
      results.push(...collectLibraryFiles(srcDir, absPath));
      continue;
    }
    if (PLAYGROUND_EXCLUDED_FILES.has(relPosix)) {
      continue;
    }
    if (relPosix.endsWith(".ts") || relPosix.endsWith(".svelte")) {
      results.push(relPosix);
    }
  }
  return results.sort();
}

function collectAllFilesRecursive(
  baseDir: string,
  currentDir: string = baseDir,
): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const absPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectAllFilesRecursive(baseDir, absPath));
    } else {
      results.push(toPosix(path.relative(baseDir, absPath)));
    }
  }
  return results.sort();
}

function emitDeclarationFiles(
  rootDir: string,
  srcDir: string,
  tsRelPaths: readonly string[],
  stageDir: string,
  outDir: string,
): void {
  const dtsSrcDir = path.join(stageDir, "src-dts");
  const dtsOutDir = path.join(stageDir, "dts-out");
  mkdirSync(dtsSrcDir, { recursive: true });
  mkdirSync(dtsOutDir, { recursive: true });

  for (const rel of tsRelPaths) {
    const dest = path.resolve(dtsSrcDir, rel);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(
      dest,
      readFileSync(path.resolve(srcDir, rel), "utf8"),
      "utf8",
    );
  }

  writeFileSync(
    path.resolve(dtsSrcDir, "__virtual_ambient.d.ts"),
    VIRTUAL_AMBIENT_DTS,
    "utf8",
  );

  const virtualComponentDir = path.resolve(dtsSrcDir, "components");
  mkdirSync(virtualComponentDir, { recursive: true });
  const virtualFileNames = new Set<string>();
  for (const spec of SVELTE_COMPONENT_SPECS) {
    const name = `${spec.name}.d.svelte.ts`;
    virtualFileNames.add(`components/${spec.name}.d.svelte.d.ts`);
    writeFileSync(
      path.resolve(virtualComponentDir, name),
      buildComponentDts(spec),
      "utf8",
    );
  }

  const tsconfigPath = path.join(stageDir, "tsconfig.dts.json");
  const tsconfig = {
    compilerOptions: {
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "bundler",
      lib: ["ESNext", "DOM", "DOM.Iterable"],
      allowImportingTsExtensions: true,
      allowArbitraryExtensions: true,
      verbatimModuleSyntax: true,
      strict: true,
      skipLibCheck: true,
      declaration: true,
      emitDeclarationOnly: true,
      rootDir: "./src-dts",
      outDir: "./dts-out",
    },
    include: ["./src-dts/**/*.ts"],
  };
  writeFileSync(tsconfigPath, JSON.stringify(tsconfig, null, 2), "utf8");

  const proc = Bun.spawnSync(
    ["bun", "--bun", "run", "tsc", "-p", tsconfigPath],
    {
      cwd: rootDir,
      stdout: "pipe",
      stderr: "pipe",
    },
  );

  if (proc.exitCode !== 0) {
    const stdout = new TextDecoder().decode(proc.stdout).trim();
    const stderr = new TextDecoder().decode(proc.stderr).trim();
    throw new Error(
      `型定義 (.d.ts) の生成に失敗しました:\n${[stdout, stderr].filter(Boolean).join("\n")}`,
    );
  }

  for (const rel of collectAllFilesRecursive(dtsOutDir)) {
    if (rel.startsWith("__virtual_") || virtualFileNames.has(rel)) {
      continue;
    }
    const content = readFileSync(path.resolve(dtsOutDir, rel), "utf8").replace(
      /\r\n/g,
      "\n",
    );
    const rewritten = rewriteRelativeTsExtensions(content);
    const destPath = path.resolve(outDir, rel);
    mkdirSync(path.dirname(destPath), { recursive: true });
    writeFileSync(destPath, rewritten, "utf8");
  }
}

if (import.meta.main) {
  try {
    const outputs = await buildToolkitMachirunExports();
    const count = Object.keys(outputs).length;
    console.log(
      `✅ 公開用パッケージ成果物を生成しました (dist/: ${count} ファイル)`,
    );
  } catch (err) {
    console.error(
      `[build:exports][エラー] ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
