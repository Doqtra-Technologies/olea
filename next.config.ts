import type { NextConfig } from "next";

// Images and PDFs are served from the WordPress media library.
const wordpress = process.env.WORDPRESS_URL ? new URL(process.env.WORDPRESS_URL) : null;

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  images: {
    // Images are served as they are, not through Vercel's image optimiser, whose usage limit left new images
    // blank (402). So every image must already be a sensible size: the photos in public/images are, and the
    // CMS sends a resized copy of each upload (?images=sized in lib/content.ts).
    unoptimized: true,
    remotePatterns: wordpress ? [new URL("/wp-content/uploads/**", wordpress)] : [],
    // The image optimizer refuses private addresses by default, which rules out a WordPress on this machine.
    dangerouslyAllowLocalIP: wordpress?.hostname === "localhost",
  },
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
