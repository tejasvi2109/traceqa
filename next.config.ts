import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Playwright must stay a plain runtime require() instead of being bundled:
  // it locates its browser binaries via paths relative to its own files and
  // loads optional native pieces dynamically, both of which break once a
  // bundler (Turbopack/webpack) inlines it into a server chunk.
  serverExternalPackages: ["playwright"],
  images: {
    // next/image only optimizes remote images from allow-listed origins,
    // otherwise /_next/image could be abused as an open image proxy. We allow
    // exactly our public screenshot bucket and nothing else.
    remotePatterns: [
      {
        protocol: "https",
        hostname: "yvkmjkkufduczwfdrfwb.supabase.co",
        pathname: "/storage/v1/object/public/step-artifacts/**",
      },
    ],
  },
};

export default nextConfig;
