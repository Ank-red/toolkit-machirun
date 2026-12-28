import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vite";
import type { Plugin } from "vite";

const UNUSED_FONT_FACE_RE =
  /@font-face\s*\{[^}]*font-family:\s*["']Material Symbols (?:Rounded|Sharp)["'][^}]*\}/g;
const OUTLINED_CDN_FALLBACK_RE =
  /,\s*url\(["']?https:\/\/cdn\.jsdelivr\.net\/[^)"']+material-symbols-outlined\.woff2["']?\)\s*format\(["']woff2["']\)/g;

function sanitizePlaygroundBeerCssPlugin(): Plugin {
  return {
    name: "ankred:playground-beercss-fonts",
    enforce: "pre",
    transform(code, id) {
      const cleanId = (id.split("?")[0] ?? "").replaceAll("\\", "/");
      if (
        !cleanId.includes("/node_modules/beercss/") ||
        !cleanId.endsWith(".css")
      ) {
        return null;
      }
      const next = code
        .replace(UNUSED_FONT_FACE_RE, "")
        .replace(OUTLINED_CDN_FALLBACK_RE, "");
      return next === code ? null : { code: next, map: null };
    },
  };
}

export default defineConfig({
  plugins: [sanitizePlaygroundBeerCssPlugin(), svelte()],
  css: {
    transformer: "lightningcss",
  },
  build: {
    outDir: "dist-playground",
    emptyOutDir: true,
  },
});
