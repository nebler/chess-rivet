import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  root: "src/web",
  base: "/drills/",
  plugins: [tailwindcss()],
  build: { outDir: process.env.CHESS_WEB_BUILD_DIR ?? "../../.data/drill-web", emptyOutDir: true },
});
