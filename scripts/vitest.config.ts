import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Scripts import the router from its build output. Point that import at the source so the
// tests don't depend on `pnpm build` having run first.
const routerSrc = fileURLToPath(new URL("../packages/router/src/index.ts", import.meta.url));

export default defineConfig({
  resolve: {
    conditions: ["kenrule-source"],
    alias: [{ find: /^.*\/packages\/router\/dist\/index\.js$/, replacement: routerSrc }],
  },
  test: { root: fileURLToPath(new URL(".", import.meta.url)), include: ["**/test/**/*.test.ts"] },
});
