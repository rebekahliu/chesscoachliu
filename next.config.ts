import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  distDir:
    process.env.NODE_ENV !== "production" &&
    process.env.NEXT_PUBLIC_LOCAL_PROD_DB === "1"
      ? ".next-prod-db"
      : ".next",
  cacheComponents: true,
  partialPrefetching: true,
};

export default nextConfig;
