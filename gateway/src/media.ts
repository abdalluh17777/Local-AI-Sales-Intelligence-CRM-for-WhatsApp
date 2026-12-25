// Media helpers: the allowed-roots check for outbound files, MIME -> kind/extension mapping, and storage of
// downloaded inbound media under data\media\<account>\<wa_message_id>.<ext>.
import { promises as fsp } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { GatewayError, type MediaKind } from './types.js';

const MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'video/mp4': 'mp4',
  'video/3gpp': '3gp',
  'video/quicktime': 'mov',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/amr': 'amr',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/zip': 'zip',
  'application/x-rar-compressed': 'rar',
  'application/vnd.rar': 'rar',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'application/json': 'json',
  'text/vcard': 'vcf',
};

/** "audio/ogg; codecs=opus" -> "audio/ogg". */
export const baseMime = (mime: string): string => (mime.split(';')[0] ?? '').trim().toLowerCase();

/** File extension (without dot) for a MIME type, falling back to the original file name, then "bin". */
export function extensionFor(mime: string | null | undefined, fileName?: string | null): string {
  const fromMime = mime ? MIME_EXT[baseMime(mime)] : undefined;
  if (fromMime) return fromMime;
  if (fileName) {
    const ext = extname(fileName).slice(1).toLowerCase();
    if (/^[a-z0-9]{1,8}$/.test(ext)) return ext;
  }
  return 'bin';
}

/** How an outbound file is sent: images, videos and audio natively, everything else as a document. */
export function outboundKind(mime: string): 'image' | 'video' | 'audio' | 'document' {
  const m = baseMime(mime);
  if (m === 'image/jpeg' || m === 'image/png' || m === 'image/webp' || m === 'image/jpg') return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  return 'document';
}

function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Validate an outbound media path: absolute, inside one of the allowed roots (checked lexically and again
 * after resolving links/junctions), an existing regular file within the size cap. Returns the real path.
 */
export async function resolveOutboundMedia(path: string, roots: string[], maxBytes: number): Promise<string> {
  if (!isAbsolute(path)) {
    throw new GatewayError(400, 'media_path_not_allowed', 'media.path must be an absolute path');
  }
  const abs = resolve(path);
  if (!roots.some((r) => isInside(abs, resolve(r)))) {
    throw new GatewayError(400, 'media_path_not_allowed', 'media.path must be inside data\\attachments or gateway\\data\\media');
  }
  let real: string;
  try {
    real = await fsp.realpath(abs);
  } catch {
    throw new GatewayError(400, 'media_not_found', 'media file does not exist');
  }
  const realRoots = await Promise.all(roots.map((r) => fsp.realpath(r).catch(() => resolve(r))));
  if (!realRoots.some((r) => isInside(real, r))) {
    throw new GatewayError(400, 'media_path_not_allowed', 'media.path resolves outside the allowed folders');
  }
  const st = await fsp.stat(real);
  if (!st.isFile()) throw new GatewayError(400, 'media_not_found', 'media.path is not a file');
  if (st.size > maxBytes) throw new GatewayError(400, 'media_too_large', `media file is larger than ${maxBytes} bytes`);
  return real;
}

/** Filesystem-safe version of a WhatsApp message id. */
export const safeName = (id: string): string => id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120) || 'media';

/** Write downloaded inbound media; returns the absolute path. */
export async function saveInboundMedia(
  mediaDir: string,
  accountId: string,
  waMessageId: string,
  ext: string,
  data: Buffer,
): Promise<string> {
  const dir = join(mediaDir, accountId);
  await fsp.mkdir(dir, { recursive: true });
  const file = join(dir, `${safeName(waMessageId)}.${ext}`);
  await fsp.writeFile(file, data);
  return file;
}

export const MEDIA_KINDS: Record<string, MediaKind> = {
  imageMessage: 'image',
  videoMessage: 'video',
  ptvMessage: 'video',
  audioMessage: 'audio',
  documentMessage: 'document',
  stickerMessage: 'sticker',
};
