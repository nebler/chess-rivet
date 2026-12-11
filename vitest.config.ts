import { defineConfig } from "vitest/config";

// Several files start their own Rivet runtime and engine processes. Running one
// per CPU can starve those processes and trip the real engine deadlines.
export default defineConfig({ test: { minWorkers: 1, maxWorkers: 3 } });
