import type { NextConfig } from "next";

// cacheComponents is intentionally OFF: all app data comes from Convex via
// client-side subscriptions (useQuery), so server-side caching buys us nothing
// and would force Suspense boundaries around every Clerk/session read.
// See DECISIONS.md.
const nextConfig: NextConfig = {
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
