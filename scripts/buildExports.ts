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

/** 公開 Svelte コンポーネント定義の単一ソーステーブル（型本体は `src/core/svelteComponentProps.ts`） */
const SVELTE_COMPONENT_SPECS = [
  {
    name: "MapCanvas",
    propsName: "MapCanvasProps",
    exportsType:
      "{ readonly fitToBounds: (bounds: GeoBounds, paddingPx?: number) => void }",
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
] as const;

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
    assertSingleSourceComponentProps(outDir);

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

function assertSingleSourceComponentProps(outDir: string): void {
  const propsDtsPath = path.resolve(
    outDir,
    "core",
    "svelteComponentProps.d.ts",
  );
  const content = readFileSync(propsDtsPath, "utf8");
  for (const spec of SVELTE_COMPONENT_SPECS) {
    const pattern = new RegExp(`export\\s+interface\\s+${spec.propsName}\\b`);
    if (!pattern.test(content)) {
      throw new Error(
        `svelteComponentProps.d.ts に公開 Props 型 "${spec.propsName}" が見つかりません。`,
      );
    }
  }
}

function buildComponentDts(
  spec: (typeof SVELTE_COMPONENT_SPECS)[number],
): string {
  const extraTypeImport =
    "exportsType" in spec
      ? `import type { GeoBounds } from "../core/types.js";\n`
      : "";
  const componentType =
    "exportsType" in spec
      ? `Component<${spec.propsName}, ${spec.exportsType}>`
      : `Component<${spec.propsName}>`;
  return `import type { Component } from "svelte";
${extraTypeImport}import type { ${spec.propsName} } from "../core/svelteComponentProps.js";

export type { ${spec.propsName} };

/** ${spec.description} */
declare const ${spec.name}: ${componentType};
export default ${spec.name};
`;
}

function buildSvelteEntryDts(): string {
  const propsNames = SVELTE_COMPONENT_SPECS.map((s) => s.propsName).join(", ");
  const componentDecls = SVELTE_COMPONENT_SPECS.map((s) => {
    const componentType =
      "exportsType" in s
        ? `Component<${s.propsName}, ${s.exportsType}>`
        : `Component<${s.propsName}>`;
    return `/** ${s.description} */\nexport declare const ${s.name}: ${componentType};`;
  }).join("\n\n");

  return `import type { Component } from "svelte";
import type { GeoBounds } from "./core/types.js";
import type { ${propsNames} } from "./core/svelteComponentProps.js";

export type { ${propsNames} };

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
