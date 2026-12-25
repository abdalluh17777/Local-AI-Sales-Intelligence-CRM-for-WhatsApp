// Small dependency-free helpers shared by the drivers, the registry and the webhook outbox.
import { randomBytes, randomInt } from 'node:crypto';
import { promises as fsp, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
let lastTime = -1;
let lastRandom: number[] = [];

/**
 * ULID-like id: 10 chars of millisecond time + 16 random chars, Crockford base32, monotonic within this
 * process (ids generated in the same millisecond increase), so sorting ids sorts by creation order.
 */
export function ulid(now: number = Date.now()): string {
  if (now <= lastTime) {
    now = lastTime;
    let i = lastRandom.length - 1;
    while (i >= 0) {
      const digit = lastRandom[i]!;
      if (digit < 31) {
        lastRandom[i] = digit + 1;
        break;
      }
      lastRandom[i] = 0;
      i--;
    }
    if (i < 0) {
      // 80 bits overflowed within one millisecond: move to the next millisecond
      now = lastTime + 1;
      lastTime = now;
    }
  } else {
    lastTime = now;
    lastRandom = Array.from({ length: 16 }, () => randomInt(32));
  }
  let time = '';
  let t = now;
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  return time + lastRandom.map((d) => CROCKFORD[d]).join('');
}

/** Short random id for accounts: 8 chars of [a-z0-9]. */
export function shortId(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = randomBytes(8);
  let out = '';
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return out;
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return delay(ms, undefined, signal ? { signal } : undefined);
}

/** Blocking sleep for start-up code paths (secrets file races, rename retries). */
export function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const RETRYABLE_FS = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY']);
const tmpName = (target: string): string => `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;

/**
 * Atomic file replace (temp file + rename). Windows can refuse the rename for a moment while an antivirus or
 * indexer holds the target open, so EPERM/EBUSY/EACCES are retried briefly.
 */
export function writeFileAtomicSync(target: string, data: string): void {
  const tmp = tmpName(target);
  writeFileSync(tmp, data, 'utf8');
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(tmp, target);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (attempt >= 10 || !RETRYABLE_FS.has(code)) {
        try {
          unlinkSync(tmp);
        } catch {
          /* ignore */
        }
        throw err;
      }
      sleepSync(20 * (attempt + 1));
    }
  }
}

export async function writeFileAtomic(target: string, data: string): Promise<void> {
  const tmp = tmpName(target);
  await fsp.writeFile(tmp, data, 'utf8');
  for (let attempt = 0; ; attempt++) {
    try {
      await fsp.rename(tmp, target);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (attempt >= 10 || !RETRYABLE_FS.has(code)) {
        await fsp.unlink(tmp).catch(() => undefined);
        throw err;
      }
      await sleep(20 * (attempt + 1));
    }
  }
}

/** Remove a file, retrying the transient Windows sharing errors; a missing file is not an error. */
export async function removeFile(target: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fsp.unlink(target);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (code === 'ENOENT') return;
      if (attempt >= 10 || !RETRYABLE_FS.has(code)) throw err;
      await sleep(20 * (attempt + 1));
    }
  }
}

/** Remove a directory tree (auth folders); missing is fine. */
export async function removeDir(target: string): Promise<void> {
  await fsp.rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}

/** Digits of a phone number or of the user part of a JID ("+966 50-1234567" / "9665...:3@s.whatsapp.net"). */
export function digitsOf(value: string): string {
  const user = value.split('@')[0]?.split(':')[0] ?? '';
  return user.replace(/\D/g, '');
}

/** "+9665..." / "9665..." -> "9665...@s.whatsapp.net". */
export function phoneToJid(phone: string): string {
  return `${digitsOf(phone)}@s.whatsapp.net`;
}

/** "9665...:12@s.whatsapp.net" -> "+9665..." (or null when there is no number). */
export function jidToPhone(jid: string | null | undefined): string | null {
  if (!jid) return null;
  const d = digitsOf(jid);
  return d ? `+${d}` : null;
}

export const nowSeconds = (): number => Math.floor(Date.now() / 1000);
export const isoNow = (): string => new Date().toISOString();

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
