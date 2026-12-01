import type { NextConfig } from 'next';

// Nothing about the workspace needs saying: Next finds its root by pnpm-workspace.yaml, and the
// shared packages are ordinary dependencies whose `dist/` is plain ES modules.
const config: NextConfig = {
  poweredByHeader: false,
  devIndicators: false,
};

export default config;
