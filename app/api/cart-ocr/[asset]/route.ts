import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { accessResponse } from '../../../../lib/request-access';

export const runtime = 'nodejs';

export async function GET(request: Request, context: { params: Promise<{ asset: string }> }) {
  const denied = accessResponse(request, true);
  if (denied) return denied;
  const { asset } = await context.params;
  let file: string;
  if (asset === 'worker.min.js') file = 'tesseract.js/dist/worker.min.js';
  else if (asset === 'eng.traineddata.gz') file = '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz';
  else if (/^tesseract-core(?:-(?:simd|relaxedsimd))?-lstm\.wasm(?:\.js)?$/.test(asset)) file = `tesseract.js-core/${asset}`;
  else return new Response(null, { status: 404 });

  const bytes = await readFile(path.join(process.cwd(), 'node_modules', file));
  return new Response(new Uint8Array(bytes), { headers: {
    'Content-Type': asset.endsWith('.js') ? 'text/javascript' : asset.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream',
    'Cache-Control': 'private, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
  } });
}
