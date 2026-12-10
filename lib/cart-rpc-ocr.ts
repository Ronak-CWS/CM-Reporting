import { appPath } from './app-path.js';
import { CART_RPC_LIMIT } from './cart-delivery';
import type { Worker } from 'tesseract.js';

export async function createCartTextReader() {
  const { createWorker, OEM } = await import('tesseract.js');
  const assets = new URL(appPath('/api/cart-ocr/'), window.location.origin).href;
  // Language and core load failures are delivered through the worker's error handler.
  return new Promise<Worker>((resolve, reject) => {
    createWorker('eng', OEM.LSTM_ONLY, {
      workerPath: `${assets}worker.min.js`, corePath: assets, langPath: assets,
      workerBlobURL: false, errorHandler: reject,
    }).then(resolve, reject);
  });
}

export function printedRpcValues(text: string) {
  // The square mark before RPC can be read as adjoining letters. The RPC prefix itself anchors the digits.
  const matches = text.matchAll(/R[ \t]*P[ \t]*C[ \t:#-]*([0-9]+(?:[ \t]+[0-9]+)*)(?![A-Z0-9]|[-.][0-9])/gi);
  return [...new Set(Array.from(matches, match => 'RPC' + match[1].replace(/\s/g, '')))].filter(value => value.length <= CART_RPC_LIMIT);
}

export function captureCartImage(source: HTMLVideoElement | HTMLImageElement, box?: { x: number; y: number; width: number; height: number }) {
  const width = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth;
  const height = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight;
  if (!width || !height) throw new Error('Wait for the camera or photo to load.');
  const crop = box || { x: 0, y: 0, width: 1, height: 1 };
  const w = width * crop.width, h = height * crop.height;
  const scale = Math.min(1, 2200 / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext('2d')!.drawImage(source, width * crop.x, height * crop.y, w, h, 0, 0, canvas.width, canvas.height);
  return canvas;
}

type PrintPass = {
  zoom: number; maxSide: number; redRange?: [number, number]; singleLine?: boolean;
};

const printPasses: PrintPass[] = [
  { zoom: 2, maxSide: 960, redRange: [0, 255] },
  { zoom: 2, maxSide: 800, redRange: [89, 195] },
  { zoom: 3, maxSide: 1200, redRange: [165, 166] },
  { zoom: 3, maxSide: 1650, singleLine: true },
];

export const CART_PRINT_PASSES = printPasses.length;

function preparePrint(source: HTMLCanvasElement, { zoom, maxSide, redRange }: PrintPass) {
  const scale = Math.min(zoom, maxSide / Math.max(source.width, source.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(source.width * scale));
  canvas.height = Math.max(1, Math.round(source.height * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  if (redRange) {
    // White letters on blue plastic separate well in red. Narrower ranges increase contrast on retries.
    const [background, lettering] = redRange;
    const contrast = 255 / (lettering - background);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < pixels.data.length; i += 4) {
      const shade = (lettering - pixels.data[i]) * contrast;
      pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = shade;
    }
    context.putImageData(pixels, 0, 0);
  }
  return canvas;
}

async function readPrintPass(source: HTMLCanvasElement, reader: Worker, pass: number, cancelled: () => boolean) {
  const { PSM } = await import('tesseract.js');
  if (cancelled()) return null;
  const treatment = printPasses[pass % CART_PRINT_PASSES];
  const closeUp = source.width / source.height > 2.5;
  await reader.setParameters({ tessedit_pageseg_mode: treatment.singleLine && closeUp ? PSM.SINGLE_LINE : PSM.SPARSE_TEXT, user_defined_dpi: '300' });
  if (cancelled()) return null;
  const image = preparePrint(source, treatment);
  try {
    const { data } = await reader.recognize(image, {}, { text: true, tsv: true });
    const values = printedRpcValues(data.text);
    if (values.length !== 1) return null;
    const value = values[0];
    // TSV word rows carry confidence for the printed ID itself, independent of nearby sticker text.
    const confident = data.tsv?.split('\n').some(line => {
      const columns = line.split('\t');
      return columns[0] === '5' && Number(columns[10]) >= 80 && printedRpcValues(columns[11] || '').includes(value);
    });
    return { value, confident };
  } finally {
    image.width = image.height = 1;
  }
}

export async function readCartPrint(source: HTMLCanvasElement, reader: Worker, pass: number, cancelled: () => boolean): Promise<string> {
  const first = await readPrintPass(source, reader, pass, cancelled);
  if (!first || cancelled()) return '';
  if (first.confident) return first.value;
  // Only uncertain digits need a second treatment. A miss goes directly to the barcode reader.
  const second = await readPrintPass(source, reader, pass + 1, cancelled);
  return second?.value === first.value ? first.value : '';
}
