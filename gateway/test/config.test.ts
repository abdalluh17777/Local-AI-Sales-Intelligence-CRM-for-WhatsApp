// Configuration, shared secrets file, helpers and the outbound media path rules.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig, loadSecrets } from '../src/config.js';
import { extensionFor, outboundKind, resolveOutboundMedia } from '../src/media.js';
import { normalizeChatJid } from '../src/server.js';
import { GatewayError } from '../src/types.js';
import { jidToPhone, ulid } from '../src/util.js';
import { makeTempDir, removeTempDir } from './helpers.js';

const dirs: string[] = [];
const tempDir = (): string => {
  const d = makeTempDir();
  dirs.push(d);
  return d;
};
afterAll(() => dirs.forEach(removeTempDir));

describe('secrets file', () => {
  it('creates data\\secrets.json with three 32-byte base64url secrets and re-reads it', () => {
    const file = join(tempDir(), 'data', 'secrets.json');
    const first = loadSecrets(file);
    for (const key of ['session_secret', 'gateway_token', 'webhook_secret'] as const) {
      expect(first[key]).toMatch(/^[A-Za-z0-9_-]{43}$/);
    }
    const onDisk = JSON.parse(readFileSync(file, 'utf8'));
    expect(onDisk).toEqual(first);
    expect(loadSecrets(file)).toEqual(first);
  });

  it('uses a file created by the API (BOM tolerated) and keeps its extra keys when filling missing ones', () => {
    const dir = tempDir();
    const file = join(dir, 'secrets.json');
    writeFileSync(file, '﻿' + JSON.stringify({ session_secret: 's1', gateway_token: 't1', webhook_secret: 'w1' }));
    expect(loadSecrets(file)).toEqual({ session_secret: 's1', gateway_token: 't1', webhook_secret: 'w1' });
    const partial = join(dir, 'partial.json');
    writeFileSync(partial, JSON.stringify({ session_secret: 'keep', extra: 1 }));
    const filled = loadSecrets(partial);
    expect(filled.session_secret).toBe('keep');
    expect(filled.gateway_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const onDisk = JSON.parse(readFileSync(partial, 'utf8'));
    expect(onDisk).toMatchObject({ session_secret: 'keep', extra: 1, gateway_token: filled.gateway_token });
  });

  it('loadConfig reads secrets from SALESAI_ROOT\\data and honours env overrides and port aliases', () => {
    const root = tempDir();
    const cfg = loadConfig({ SALESAI_ROOT: root, SALESAI_GATEWAY_PORT: '9999' });
    const secrets = JSON.parse(readFileSync(join(root, 'data', 'secrets.json'), 'utf8'));
    expect(cfg.token).toBe(secrets.gateway_token);
    expect(cfg.webhookSecret).toBe(secrets.webhook_secret);
    expect(cfg.port).toBe(9999);
    expect(cfg.host).toBe('127.0.0.1');
    expect(cfg.webhookUrl).toBe('http://127.0.0.1:8820/internal/wa/events');
    expect(cfg.dataDir).toBe(join(root, 'gateway', 'data'));
    expect(cfg.authDir).toBe(join(root, 'gateway', 'auth'));
    expect(cfg.attachmentsDir).toBe(join(root, 'data', 'attachments'));
    expect(cfg.fake).toBe(false);

    const over = loadConfig({
      SALESAI_ROOT: root,
      GATEWAY_PORT: '8899',
      SALESAI_GATEWAY_PORT: '9999',
      GATEWAY_HOST: '0.0.0.0',
      GATEWAY_TOKEN: 'tok',
      WEBHOOK_SECRET: 'sec',
      FAKE_WA: '1',
    });
    expect(over.port).toBe(8899);
    expect(over.host).toBe('127.0.0.1'); // never anything but loopback
    expect(over.token).toBe('tok');
    expect(over.webhookSecret).toBe('sec');
    expect(over.fake).toBe(true);
  });
});

describe('helpers', () => {
  it('ulid ids are 26 chars, unique and sort in creation order', () => {
    const ids = Array.from({ length: 2000 }, () => ulid());
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => /^[0-9A-HJKMNP-TV-Z]{26}$/.test(id))).toBe(true);
    expect([...ids].sort()).toEqual(ids);
  });

  it('normalises chat JIDs and refuses groups', () => {
    expect(normalizeChatJid('966500000001@s.whatsapp.net')).toBe('966500000001@s.whatsapp.net');
    expect(normalizeChatJid('966500000001:12@s.whatsapp.net')).toBe('966500000001@s.whatsapp.net');
    expect(normalizeChatJid('+966 50 000 0001')).toBe('966500000001@s.whatsapp.net');
    expect(normalizeChatJid('966500000001@c.us')).toBe('966500000001@s.whatsapp.net');
    expect(normalizeChatJid('123456789012345@lid')).toBe('123456789012345@lid');
    expect(normalizeChatJid('120363000000000000@g.us')).toBeNull();
    expect(normalizeChatJid('status@broadcast')).toBeNull();
    expect(jidToPhone('966500000001:3@s.whatsapp.net')).toBe('+966500000001');
  });

  it('maps MIME types to send kinds and file extensions', () => {
    expect(outboundKind('image/jpeg')).toBe('image');
    expect(outboundKind('image/gif')).toBe('document');
    expect(outboundKind('audio/ogg; codecs=opus')).toBe('audio');
    expect(outboundKind('video/mp4')).toBe('video');
    expect(outboundKind('application/pdf')).toBe('document');
    expect(extensionFor('audio/ogg; codecs=opus')).toBe('ogg');
    expect(extensionFor('application/x-unknown', 'عرض.DOCX')).toBe('docx');
    expect(extensionFor(null)).toBe('bin');
  });

  it('allows outbound media only from the allowed roots', async () => {
    const root = tempDir();
    const allowed = join(root, 'attachments');
    const media = join(root, 'media');
    mkdirSync(join(allowed, 'sub'), { recursive: true });
    mkdirSync(media, { recursive: true });
    const ok = join(allowed, 'sub', 'a.pdf');
    writeFileSync(ok, 'x');
    writeFileSync(join(root, 'secret.txt'), 'x');
    await expect(resolveOutboundMedia(ok, [allowed, media], 1000)).resolves.toBe(ok);
    const reject = async (p: string, code: string) => {
      const err = await resolveOutboundMedia(p, [allowed, media], 1000).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(GatewayError);
      expect((err as GatewayError).status).toBe(400);
      expect((err as GatewayError).code).toBe(code);
    };
    await reject(join(root, 'secret.txt'), 'media_path_not_allowed');
    await reject(join(allowed, '..', 'secret.txt'), 'media_path_not_allowed');
    await reject('sub/a.pdf', 'media_path_not_allowed');
    await reject(allowed, 'media_path_not_allowed');
    await reject(join(allowed, 'missing.pdf'), 'media_not_found');
    await reject(join(allowed, 'sub'), 'media_not_found');
    writeFileSync(join(media, 'big.bin'), Buffer.alloc(2000));
    await reject(join(media, 'big.bin'), 'media_too_large');
  });
});
