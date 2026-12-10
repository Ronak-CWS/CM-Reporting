import { BrowserCodeReader } from '@zxing/browser';
import { MultiFormatOneDReader, DataMatrixReader, QRCodeReader, NotFoundException, ChecksumException, FormatException } from '@zxing/library';
import { barcodeRpcValue } from './cart-delivery';

// Use the cart-label readers directly. ZXing's general dispatcher logs ordinary
// per-format misses as warnings before trying the next reader.
export function createCartBarcodeReader() {
  const readers = [new MultiFormatOneDReader(), new DataMatrixReader(), new QRCodeReader()];
  return (frame: HTMLCanvasElement) => {
    const bitmap = BrowserCodeReader.createBinaryBitmapFromCanvas(frame);
    for (const reader of readers) {
      try {
        const value = barcodeRpcValue(reader.decode(bitmap).getText());
        if (value) return value;
      } catch (error) {
        if (!(error instanceof NotFoundException || error instanceof ChecksumException || error instanceof FormatException)) throw error;
      } finally {
        reader.reset();
      }
    }
    return '';
  };
}
