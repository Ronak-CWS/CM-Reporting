'use client';

import Image from 'next/image';
import { useCallback, useEffect, useId, useRef, useState, type MouseEvent } from 'react';
import type { Worker } from 'tesseract.js';
import { CART_RPC_LIMIT } from '../../lib/cart-delivery';
import { CART_PRINT_PASSES, captureCartImage, createCartTextReader, readCartPrint } from '../../lib/cart-rpc-ocr';
import AppIcon from './AppIcon';

type ScanSource = { kind: 'camera' } | { kind: 'photo'; url: string };
type Crop = { x: number; y: number; width: number; height: number };
const cameraGuide: Crop = { x: 0.06, y: 0.35, width: 0.88, height: 0.3 };

type ReaderProps = {
  bin: string;
  source: ScanSource;
  onRead: (value: string) => void;
  onClose: () => void;
  getTextReader: () => Promise<Worker>;
  releaseTextReader: () => void;
};

function LabelReader({ bin, source, onRead, onClose, getTextReader, releaseTextReader }: ReaderProps) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const photo = useRef<HTMLImageElement>(null);
  const scanArea = useRef<((area: Crop) => void) | null>(null);
  const [message, setMessage] = useState('Starting scanner…');

  useEffect(() => {
    const modal = dialog.current!;
    const preview = video.current;
    const picture = photo.current;
    let closed = false;
    let mediaReady = false;
    let scanning = false;
    let readingText = false;
    let timer: number | undefined;
    let stream: MediaStream | undefined;
    let textReader: Worker | null | undefined; // undefined while loading, null if unavailable.
    let readBarcode: ((frame: HTMLCanvasElement) => string) | null | undefined;
    let area = preview ? cameraGuide : undefined;
    let pass = 0;
    modal.showModal();

    function schedule(delay = 0) {
      if (closed || !mediaReady || scanning || textReader === undefined) return;
      clearTimeout(timer);
      timer = window.setTimeout(scan, delay);
    }

    async function scan() {
      const element = preview || picture;
      if (closed || scanning || !element) return;
      scanning = true;
      const sampledArea = area;
      const reader = textReader;
      const stale = () => closed || area !== sampledArea;
      let retryDelay: number | undefined;
      try {
        const frame = captureCartImage(element, sampledArea);
        let value = '';
        if (reader) {
          readingText = true;
          try { value = await readCartPrint(frame, reader, pass++, stale); }
          catch { if (!closed) { releaseTextReader(); textReader = null; } }
          finally { readingText = false; }
        }
        if (stale()) return;

        if (!value) {
          if (readBarcode === undefined) {
            readBarcode = await import('../../lib/cart-label-barcode').then(module => module.createCartBarcodeReader()).catch(() => null);
          }
          if (stale()) return;
          try { value = readBarcode?.(frame) || ''; }
          catch { readBarcode = null; }
        }
        if (value) {
          closed = true;
          onRead(value);
          onClose();
          return;
        }
        if (!readBarcode && textReader === null) {
          setMessage('The scanner is unavailable. Close it and enter the RPC# by hand.');
          return;
        }
        if (picture && (!textReader || pass >= CART_PRINT_PASSES)) {
          setMessage('Could not read this label. Tap the printed RPC# in the photo to look more closely.');
          return;
        }
        setMessage(textReader ? 'Looking for a label. Center the printed RPC# or barcode.' : 'Center the barcode in the frame.');
        if (preview || textReader) retryDelay = preview ? 100 : 0;
      } catch {
        if (!closed) setMessage('Could not read this image. Close the scanner and try again.');
      } finally {
        scanning = false;
        if (area !== sampledArea) schedule();
        else if (retryDelay !== undefined) schedule(retryDelay);
      }
    }

    // Start the OCR engine alongside the camera permission/focus time.
    void getTextReader().then(reader => { textReader = reader; schedule(); }, () => { textReader = null; schedule(); });
    async function start() {
      try {
        if (preview) {
          stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
          if (closed) { stream.getTracks().forEach(track => track.stop()); return; }
          preview.srcObject = stream;
          await preview.play();
        } else if (picture) await picture.decode();
      } catch (error) {
        if (!closed) setMessage(error instanceof DOMException && error.name === 'NotAllowedError'
          ? 'Allow camera access to scan, or close the scanner and enter the RPC#.'
          : picture ? 'This photo could not be opened. Try the live camera or enter the RPC#.'
          : 'Could not open the camera. Check the camera connection and browser permission, or enter the RPC#.');
        return;
      }
      if (closed) return;
      mediaReady = true;
      setMessage(textReader === undefined ? 'Loading the text reader…' : textReader ? 'Reading the printed RPC#…' : 'Reading the barcode…');
      scanArea.current = crop => { area = crop; pass = 0; schedule(); };
      schedule();
    }

    void start();
    return () => {
      closed = true;
      scanArea.current = null;
      clearTimeout(timer);
      stream?.getTracks().forEach(track => track.stop());
      if (readingText) releaseTextReader();
      modal.close();
    };
  }, [source, onRead, onClose, getTextReader, releaseTextReader]);

  function readAroundPoint(event: MouseEvent<HTMLImageElement>) {
    const image = event.currentTarget;
    const rect = image.getBoundingClientRect();
    const width = 0.45;
    const height = Math.min(0.22, width * image.naturalWidth / image.naturalHeight / 4);
    const x = Math.min(1 - width, Math.max(0, (event.clientX - rect.left) / rect.width - width / 2));
    const y = Math.min(1 - height, Math.max(0, (event.clientY - rect.top) / rect.height - height / 2));
    scanArea.current?.({ x, y, width, height });
  }

  return <dialog ref={dialog} className="driver-camera cart-scanner" aria-labelledby={title} onCancel={onClose}>
    <div className="driver-camera-heading"><h2 id={title}>Read {bin.toLowerCase()} label</h2>
      <button type="button" className="driver-exit" onClick={onClose}>Close scanner</button></div>
    <p>{source.kind === 'photo' ? 'The scanner reads the printed RPC# first and uses the barcode if needed.' : 'Center the printed RPC# in the frame. The scanner can also read the barcode.'}</p>
    <div className="cart-scanner__preview">
      {source.kind === 'photo'
        ? <Image ref={photo} unoptimized width={640} height={480} src={source.url} alt="Cart label to read" onClick={readAroundPoint} />
        : <div className="cart-scanner__camera"><video ref={video} autoPlay muted playsInline aria-label="Live cart label camera" />
            <span aria-hidden="true" className="cart-scanner__guide" /></div>}
    </div>
    <p className="cart-scanner__result" role="status">{message}</p>
  </dialog>;
}

type RpcField = { bin: string; value: string; onChange: (code: string) => void; optional?: boolean };

export default function CartLabelScanner({ fields, disabled, photoUrl }: {
  fields: RpcField[]; disabled: boolean; photoUrl?: string;
}) {
  const id = useId();
  const [scan, setScan] = useState<{ bin: string; source: ScanSource } | null>(null);
  const activeField = fields.find(field => field.bin === scan?.bin);
  const close = useCallback(() => setScan(null), []);
  const textReader = useRef<Promise<Worker> | null>(null);
  const getTextReader = useCallback(() => {
    if (textReader.current) return textReader.current;
    const pending = createCartTextReader();
    textReader.current = pending;
    void pending.catch(() => { if (textReader.current === pending) textReader.current = null; });
    return pending;
  }, []);
  const releaseTextReader = useCallback(() => {
    const pending = textReader.current;
    textReader.current = null;
    void pending?.then(reader => reader.terminate()).catch(() => {});
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(getTextReader, 0);
    return () => { clearTimeout(timer); releaseTextReader(); };
  }, [getTextReader, releaseTextReader]);
  return <>
    {fields.map(({ bin, value, onChange, optional }, index) => <div className="form-field cart-rpc" key={bin}>
      <label htmlFor={`${id}-${index}`}>{bin} RPC#{optional && ' (optional)'}</label>
      <div><input id={`${id}-${index}`} type="text" required={!optional} maxLength={CART_RPC_LIMIT} autoComplete="off"
        spellCheck={false} disabled={disabled} value={value} onChange={event => onChange(event.target.value)} />
        <button className="button button--secondary" type="button" disabled={disabled}
          onClick={() => setScan({ bin, source: { kind: 'camera' } })}>
          <AppIcon name="barcode" size={18} />Scan {bin.toLowerCase()} label</button>
        {photoUrl && <button type="button" className="text-button" disabled={disabled}
          onClick={() => setScan({ bin, source: { kind: 'photo', url: photoUrl } })}>Read {bin.toLowerCase()} RPC# from photo</button>}
      </div>
    </div>)}
    {scan && activeField && <LabelReader bin={activeField.bin} source={scan.source} onRead={activeField.onChange}
      onClose={close} getTextReader={getTextReader} releaseTextReader={releaseTextReader} />}
  </>;
}
