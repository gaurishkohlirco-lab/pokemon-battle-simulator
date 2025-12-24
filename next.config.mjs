// next.config.mjs
/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "export",

  // Avoid Next Image Optimization server requirement (even if you don't use next/image)
  images: { unoptimized: true },

  // Makes /battle become /battle/index.html instead of /battle.html (better for static hosts)
  trailingSlash: true,
};

export default nextConfig;
