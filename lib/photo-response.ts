export function privatePhotoResponse(request: Request, body: Uint8Array<ArrayBuffer>, photo: { fileName: string; contentType: string; size: number }) {
  const download = new URL(request.url).searchParams.has('download');
  return new Response(body, { headers: {
    'Content-Type': photo.contentType,
    'Content-Length': String(photo.size),
    'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(photo.fileName)}`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  } });
}
