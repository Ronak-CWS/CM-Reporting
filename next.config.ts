import type { NextConfig } from 'next';
import { basePath } from './lib/app-path.js';

const nextConfig: NextConfig = {
  basePath: basePath(),
  // IIS owns the application-directory redirect in production. Local dev uses Next's redirects.
  skipTrailingSlashRedirect: process.env.NODE_ENV === 'production',
  poweredByHeader: false,
  devIndicators: false,
  outputFileTracingIncludes: {
    '/api/cart-ocr/*': ['./node_modules/tesseract.js/dist/worker.min.js', './node_modules/tesseract.js-core/*-lstm.wasm*',
      './node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'],
  },
  serverExternalPackages: ['sharp', 'heic-decode', '@pdf-lib/fontkit'],
  experimental: { proxyClientMaxBodySize: '32mb' },
};

export default nextConfig;
