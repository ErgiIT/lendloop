import { defineConfig } from "vitest/config";

// convex-test runs Convex functions in an edge-like runtime (Web Crypto,
// fetch, no Node APIs), close to the real Convex runtime.
export default defineConfig({
  test: {
    environment: "edge-runtime",
    include: ["convex/**/*.test.ts"],
  },
});
