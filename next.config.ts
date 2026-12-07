import type { NextConfig } from "next";

// cacheComponents is left off on purpose: every /app screen is per-user and
// per-tenant, so classic dynamic rendering is the simpler, safer default.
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
