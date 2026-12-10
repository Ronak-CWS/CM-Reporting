import type { NextConfig } from 'next';
import { basePath } from './lib/app-path.js';

const releasePort = Number(process.env.CM_LOCAL_RELEASE_PORT);
const forwardingLocalRelease = process.env.NODE_ENV === 'development' && Number.isInteger(releasePort)
  && releasePort >= 1024 && releasePort <= 65535 && releasePort !== Number(process.env.PORT || 3000);

const nextConfig: NextConfig = {
  basePath: basePath(),
  // Next handles its own HMR socket before rewrites. Give the forwarding server
  // a separate asset prefix so the browser connects to the runtime that built its page.
  assetPrefix: forwardingLocalRelease ? basePath() + '/_forwarder' : undefined,
  // IIS owns the application-directory redirect in production. Local dev uses Next's redirects.
  skipTrailingSlashRedirect: process.env.NODE_ENV === 'production',
  poweredByHeader: false,
  // Local developers can serve a tested checkout through the existing sign-in origin.
  // The upstream is always loopback. Hosted builds use their own application routes.
  async rewrites() {
    if (!forwardingLocalRelease) return [];
    const prefix = basePath();
    return {
      beforeFiles: [{
        source: prefix + '/:path*',
        destination: 'http://127.0.0.1:' + releasePort + prefix + '/:path*',
        basePath: false,
      }],
      afterFiles: [],
      fallback: [],
    };
  },
  devIndicators: false,
  outputFileTracingIncludes: {
    '/api/cart-ocr/*': ['./node_modules/tesseract.js/dist/worker.min.js', './node_modules/tesseract.js-core/*-lstm.wasm*',
      './node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'],
  },
  serverExternalPackages: ['sharp', 'heic-decode', '@pdf-lib/fontkit'],
  experimental: { proxyClientMaxBodySize: '32mb' },
};

export default nextConfig;
