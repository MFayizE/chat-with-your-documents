import type { NextConfig } from "next";

// The browser only ever talks to this Next.js origin. /api/* is proxied to the Express API, so
// the session cookie is first-party and the API needs no CORS. Rewrites are resolved at build
// time, so API_URL must be set when running `next build` (see web/Dockerfile).
const API_URL = process.env.API_URL ?? "http://localhost:4000";

const nextConfig: NextConfig = {
  output: "standalone",
  // The e2e suite runs its own dev server next to yours, so it needs its own build folder.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  // The dev-only "N" badge covers the Send button on phone-sized screens.
  devIndicators: false,
  experimental: {
    // Answers can take longer than the default 30 s when the AI service is retried or falls back.
    proxyTimeout: 120_000,
    // Proxied request bodies are cut at 10 MB by default, which would truncate uploads between
    // 10 and 25 MB (the API's file limit). Leave room for the multipart framing.
    proxyClientMaxBodySize: "26mb",
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API_URL}/api/:path*` }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

export default nextConfig;
