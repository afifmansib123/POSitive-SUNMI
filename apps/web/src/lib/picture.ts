import { PICTURE_LIMITS, type PictureUse } from '@positive/documents';
import { ApiError } from './api';
import type { Picture } from './types';

// A picture on its way from a person's computer or phone to the backend (chapter 29).
//
// What it is and whether it is too large is the backend's to say, from the bytes. This file
// only saves the person a refusal they could do nothing about: a photograph straight from a
// phone is several megabytes and four thousand dots wide, and neither a 58 mm paper nor a
// customer's display can show more than a fraction of that. So a picture larger than its use
// can show is made smaller here, in the browser, before it is sent.
const LONGEST_SIDE: Record<PictureUse, number> = { logo: 576, receipt: 576, display_idle: 1920, display_payment: 1920 };

export async function fit(file: File, use: PictureUse): Promise<Blob> {
  const most = LONGEST_SIDE[use];
  let drawn: ImageBitmap;
  try { drawn = await createImageBitmap(file); } catch { return file; } // not something a browser can draw: the backend will say what it is not
  const side = Math.max(drawn.width, drawn.height);
  if (side <= most && file.size <= PICTURE_LIMITS[use].bytes) { drawn.close(); return file; }
  const scale = Math.min(1, most / side);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(drawn.width * scale));
  canvas.height = Math.max(1, Math.round(drawn.height * scale));
  const pen = canvas.getContext('2d')!;
  // Paper is white: what was transparent must not come out black once it is a JPEG.
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.drawImage(drawn, 0, 0, canvas.width, canvas.height);
  drawn.close();
  // A drawing with few colours stays a PNG when that is small enough; a photograph becomes a JPEG.
  const as = (type: string, quality?: number) => new Promise<Blob | null>((ok) => canvas.toBlob(ok, type, quality));
  const png = file.type === 'image/png' ? await as('image/png') : null;
  if (png && png.size <= PICTURE_LIMITS[use].bytes) return png;
  return (await as('image/jpeg', 0.85)) ?? file;
}

// Sent as its own bytes, under an id made here once: sent again after no answer, it is the
// same picture and is kept once.
export async function upload(file: File, use: PictureUse, id: string): Promise<Picture> {
  const body = await fit(file, use);
  let answer: { ok: true; data: Picture } | { ok: false; error: string; message: string; details?: unknown } | null = null;
  try {
    const res = await fetch(`/api/v1/pictures/${id}?use=${use}&name=${encodeURIComponent(file.name.slice(0, 120) || 'picture')}`, { method: 'PUT', headers: { 'Content-Type': body.type || 'application/octet-stream' }, body });
    answer = await res.json();
  } catch { /* no answer, or not JSON */ }
  if (!answer) throw new ApiError('UNREACHABLE', 'The backend did not answer.');
  if (answer.ok) return answer.data;
  if (answer.error === 'UNAUTHENTICATED') window.location.assign('/sign-in?again=1');
  throw new ApiError(answer.error, answer.message, answer.details);
}

export const pictureSrc = (id: string) => `/api/v1/pictures/${id}/content`;
