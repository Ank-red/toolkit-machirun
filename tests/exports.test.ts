import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  listFilesRecursive,
  verifyDistExportsSync,
  verifyPackageJsonFiles,
} from "@ankred/toolkit-dev/packageVerify";
import { compile, compileModule } from "svelte/compiler";
import { buildToolkitMachirunExports } from "../scripts/buildExports.ts";

const ROOT_DIR = path.resolve(import.meta.dir, "..");
const DIST_DIR = path.resolve(ROOT_DIR, "dist");

const MAP_CANVAS_EFFECT_DEPENDENCIES = [
  "layers",
  "background",
  "coordinateTransform",
  "center",
  "zoom",
  "bearingDeg",
  "orientationMode",
  "followPosition",
  "widthPx",
  "heightPx",
  "selectedFeature",
  "highlightedFeatures",
  "routePlan",
  "position",
  "renderTick",
] as const;

describe("exports: dist/ 成果物同期検証", () => {
  test(
    "dist/ が src/ 生成結果と完全一致し、.ts 参照・import type・<script lang='ts'> を含まない",
    async () => {
      const expectedOutputs = await buildToolkitMachirunExports(ROOT_DIR, {
        write: false,
        format: true,
      });
      const result = verifyDistExportsSync({
        rootDir: ROOT_DIR,
        expectedFiles: expectedOutputs,
      });
      expect(result.runtimeFiles.length).toBeGreaterThan(0);
    },
    { timeout: 60_000 },
  );

  test("package.json の公開ターゲットと files 収録に不整合がない", () => {
    const result = verifyPackageJsonFiles({ rootDir: ROOT_DIR });
    expect(result.checkedTargets.length).toBeGreaterThan(0);
  });

  test("dist/ 配下の .svelte.js と .svelte が TS 変換なしでコンパイルを通過する", () => {
    const distFiles = listFilesRecursive(DIST_DIR);
    const svelteModules = distFiles.filter((f) => f.endsWith(".svelte.js"));
    for (const rel of svelteModules) {
      const content = readFileSync(path.resolve(DIST_DIR, rel), "utf8");
      const compiled = compileModule(content, {
        filename: rel,
        generate: "client",
      });
      expect(compiled.js.code.length).toBeGreaterThan(0);
    }

    const svelteComponents = distFiles.filter((f) => f.endsWith(".svelte"));
    expect(svelteComponents.length).toBeGreaterThan(0);
    for (const rel of svelteComponents) {
      const content = readFileSync(path.resolve(DIST_DIR, rel), "utf8");
      const compiled = compile(content, {
        filename: rel,
        generate: "client",
      });
      expect(compiled.js.code.length).toBeGreaterThan(0);
    }
  });

  test("dist/components/*.svelte の $effect リアクティブ依存が保持されている", () => {
    const componentSpecs = [
      {
        file: "MapCanvas.svelte",
        requiredIdentifiers: MAP_CANVAS_EFFECT_DEPENDENCIES,
      },
      {
        file: "MapLayerPanel.svelte",
        requiredIdentifiers: ["background"] as const,
      },
    ];

    for (const spec of componentSpecs) {
      const content = readFileSync(
        path.join(DIST_DIR, "components", spec.file),
        "utf8",
      );
      const effectBlocks = extractEffectBlocks(content);
      expect(
        effectBlocks.length,
        `dist/components/${spec.file} に $effect ブロックがない`,
      ).toBeGreaterThan(0);

      const combinedEffects = effectBlocks.join("\n");
      for (const ident of spec.requiredIdentifiers) {
        expect(
          new RegExp(`\\b${ident}\\b`).test(combinedEffects),
          `dist/components/${spec.file} の $effect から依存識別子 ${ident} が消失している`,
        ).toBe(true);
      }
    }
  });
});

function extractEffectBlocks(source: string): string[] {
  const blocks: string[] = [];
  const marker = "$effect(";
  let searchFrom = 0;

  while (searchFrom < source.length) {
    const start = source.indexOf(marker, searchFrom);
    if (start === -1) break;
    const openBrace = source.indexOf("{", start + marker.length);
    if (openBrace === -1) break;

    let depth = 0;
    let closeBrace = -1;
    for (let i = openBrace; i < source.length; i += 1) {
      const ch = source[i];
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          closeBrace = i;
          break;
        }
      }
    }
    if (closeBrace === -1) break;

    blocks.push(source.slice(openBrace + 1, closeBrace));
    searchFrom = closeBrace + 1;
  }

  return blocks;
}
