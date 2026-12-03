import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { conditions: ["kenrule-source"] },
  test: { include: ["test/**/*.test.ts"] },
});
