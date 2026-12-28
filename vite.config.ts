import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [svelte()],
  css: {
    transformer: "lightningcss",
  },
  build: {
    outDir: "dist-playground",
    emptyOutDir: true,
  },
});
