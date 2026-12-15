/** @type {import('next').NextConfig} */
const path = require('path');
const { resolveBrowserBuildIdentity } = require('./browser-build-identity.cjs');
const distDir = process.env.NEXT_DIST_DIR || (process.env.NODE_ENV === 'production' ? '.next-build' : '.next');

module.exports = (phase) => {
const browserBuildId = resolveBrowserBuildIdentity({ phase, directory: path.resolve(__dirname, distDir) });
const nextConfig = {
  ...(browserBuildId ? { deploymentId: browserBuildId, generateBuildId: async () => browserBuildId } : {}),
  skipTrailingSlashRedirect: true,
  // Keep production builds isolated from an active local dev server. Next can
  // corrupt the shared webpack cache when `next build` and `next dev` write to
  // the same directory, which previously made visual QA fail with transient
  // `__webpack_modules__[moduleId] is not a function` errors.
  distDir,
  transpilePackages: ['@sabalanerp/contract-product-graph'],
  webpack(config, { dev } = {}) {
    // The shared package is CommonJS for the backend runtime. Point the
    // frontend bundler at its TypeScript source so Fast Refresh never injects
    // ESM hot-reload code into the already-compiled CommonJS artifact.
    config.resolve.alias['@sabalanerp/contract-product-graph'] = path.resolve(
      __dirname,
      '../packages/contract-product-graph/src/index.ts'
    );
    if (dev) {
      // Next's refresh loader emits import.meta for .js even when the package
      // declares CommonJS. Accept both syntaxes only for this package's built
      // public exports; keep backend CJS, package resolution and production intact.
      config.module.rules.push({
        test: /\.js$/,
        include: path.dirname(require.resolve('@sabalanerp/partner-sales-contracts')),
        type: 'javascript/auto',
      });
    }
    return config;
  },
  env: {
    NEXT_PUBLIC_BROWSER_BUILD_ID: browserBuildId,
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL || (process.env.NODE_ENV === 'production' ? '/api' : 'http://localhost:5000'),
  },
  experimental: {
    cpus: 1,
    // The development API rewrite must proxy a 50 MiB upload plus its multipart envelope.
    ...(process.env.BACKEND_API_ORIGIN && { middlewareClientMaxBodySize: '51mb' }),
  },
  // The release-critical visual suite intentionally visits nearly every ERP
  // route. Dispose inactive development entries promptly so that this broad
  // navigation audit cannot exhaust the local container before V8 can collect
  // its compilation graph.
  onDemandEntries: {
    maxInactiveAge: 15 * 1000,
    pagesBufferLength: 1,
  },
  async rewrites() {
    if (!process.env.BACKEND_API_ORIGIN) return [];
    return [
      {
        source: '/api/:path*',
        destination: `${process.env.BACKEND_API_ORIGIN}/api/:path*`,
      },
      {
        source: '/socket.io/:path*',
        destination: `${process.env.BACKEND_API_ORIGIN}/socket.io/:path*/`,
      },
    ];
  },
  // PWA Configuration
  async headers() {
    return [
      {
        source: '/manifest.json',
        headers: [
          {
            key: 'Content-Type',
            value: 'application/manifest+json',
          },
        ],
      },
      {
        source: '/:worker(sw|support-notifications-sw).js',
        headers: [
          {
            key: 'Content-Type',
            value: 'application/javascript',
          },
          {
            key: 'Cache-Control',
            value: 'public, max-age=0, must-revalidate',
          },
        ],
      },
    ];
  },
}

return nextConfig;
};
