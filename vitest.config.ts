import { defaultExclude, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    fileParallelism: false,
    // Exported target regressions are evidence, never host test suites.
    exclude: [...defaultExclude, "**/.rem/**"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      reporter: ["text", "lcov"],
    },
  },
});
