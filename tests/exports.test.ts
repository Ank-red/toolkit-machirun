import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { buildToolkitMachirunExports } from "../scripts/buildExports.ts";

const ROOT_DIR = path.resolve(import.meta.dir, "..");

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
    "package.json の全 exports エントリが存在し、src/ 生成結果と一致する",
    async () => {
      const pkg = JSON.parse(
        readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"),
      ) as {
        exports: Record<
          string,
          { types?: string; svelte?: string; default?: string }
        >;
      };

      const expectedOutputs = await buildToolkitMachirunExports(ROOT_DIR, {
        write: false,
        format: true,
      });

      for (const [subpath, target] of Object.entries(pkg.exports)) {
        for (const fileRef of [target.types, target.svelte, target.default]) {
          if (!fileRef) continue;
          const abs = path.join(ROOT_DIR, fileRef);
          expect(existsSync(abs), `${subpath} -> ${fileRef} が存在しない`).toBe(
            true,
          );
        }
      }

      const svelteComponents = [
        "MapCanvas",
        "MapLayerPanel",
        "MapFeatureSheet",
        "MapRoutePanel",
      ];
      for (const name of svelteComponents) {
        expect(
          existsSync(
            path.join(ROOT_DIR, "dist", "components", `${name}.svelte`),
          ),
        ).toBe(true);
        expect(
          existsSync(
            path.join(ROOT_DIR, "dist", "components", `${name}.svelte.d.ts`),
          ),
        ).toBe(true);
        expect(
          existsSync(
            path.join(ROOT_DIR, "dist", "components", `${name}.d.svelte.ts`),
          ),
        ).toBe(true);
      }

      for (const [rel, expectedContent] of Object.entries(expectedOutputs)) {
        const actualPath = path.join(ROOT_DIR, "dist", rel);
        expect(existsSync(actualPath), `dist/${rel} が不足している`).toBe(true);
        const actualContent = readFileSync(actualPath, "utf8").replace(
          /\r\n/g,
          "\n",
        );
        expect(actualContent).toBe(expectedContent);
      }
    },
    { timeout: 20_000 },
  );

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
        path.join(ROOT_DIR, "dist", "components", spec.file),
        "utf8",
      );
      expect(content).not.toMatch(/<script[^>]*\blang=["']ts["']/);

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
