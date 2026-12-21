import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { buildToolkitMachirunExports } from "../scripts/buildExports.ts";

const ROOT_DIR = path.resolve(import.meta.dir, "..");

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
});
