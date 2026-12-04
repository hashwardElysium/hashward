import { dirname, resolve } from "path";
import { fileURLToPath } from "url";

const here = dirname(fileURLToPath(import.meta.url));

// NEXT_DIST: lets a deploy script build into a separate folder without touching the local .next.
/** @type {import('next').NextConfig} */
const nextConfig = {
  distDir: process.env.NEXT_DIST || ".next",
  experimental: { externalDir: true },
  outputFileTracingRoot: resolve(here, ".."),
  webpack(config) {
    // The SDK lives outside this package (../sdk/src): resolve its dependencies from web/node_modules.
    config.resolve.modules = [resolve(here, "node_modules"), ...(config.resolve.modules || ["node_modules"])];
    return config;
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
