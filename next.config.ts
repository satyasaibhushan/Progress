import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Vercel owns output tracing; self-hosted Docker builds use standalone output.
  output: process.env.VERCEL ? undefined : "standalone",
  experimental: {
    turbopackPluginRuntimeStrategy: "workerThreads",
  },
  async headers() {
    return [
      {
        source: "/oauth/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "no-store",
          },
          {
            // No form-action: Chromium also applies it to the redirect after Allow, which goes to the
            // client's registered callback on another origin.
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; base-uri 'none'",
          },
          {
            key: "X-Frame-Options",
            value: "DENY",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
