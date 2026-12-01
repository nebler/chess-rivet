import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  root: "src/web",
  base: "/drills/",
  plugins: [tailwindcss()],
  build: { outDir: "../../.data/drill-web", emptyOutDir: true },
});
