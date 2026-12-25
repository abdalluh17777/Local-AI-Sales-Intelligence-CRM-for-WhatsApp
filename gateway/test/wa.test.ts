// Baileys driver contract tests with a mocked socket (no network): connection handling, reconnect policy,
// inbound message / status / contact / call translation, and the shape of outgoing sends.
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DisconnectReason, proto, type WAMessage, type WASocket } from '@whiskeysockets/baileys';
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { DriverHost } from '../src/driver.js';
import { createLogger } from '../src/log.js';
import type { ConnectionChange } from '../src/types.js';
import {
  BaileysDriver,
  classifyClose,
  describeMessage,
  mapStatus,
  phoneFromUserId,
  type SocketFactory,
} from '../src/wa.js';
import { makeTempDir, removeTempDir, waitFor } from './helpers.js';

const dirs: string[] = [];
afterAll(() => dirs.forEach(removeTempDir));

const boom = (statusCode: number): Error => Object.assign(new Error(`closed ${statusCode}`), { output: { statusCode } });

class MockSocket {
  readonly ev = new EventEmitter();
  user: { id: string; name?: string } | undefined;
  authState = { creds: { platform: 'smbi' } };
  readonly sent: { jid: string; content: Record<string, unknown>; options: Record<string, unknown> }[] = [];
  readonly presences: { state: string; jid?: string }[] = [];
  readonly reads: unknown[] = [];
  ended = 0;
  loggedOut = 0;
  signalRepository = {
    lidMapping: {
      getPNForLID: async (lid: string) => (lid.startsWith('555') ? '966500000055@s.whatsapp.net' : null),
    },
  };

  open(): void {
    this.user = { id: '966511112222:7@s.whatsapp.net', name: 'Demo Sales' };
    this.ev.emit('connection.update', { connection: 'open' });
  }

  close(code: number): void {
    this.ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: boom(code), date: new Date() } });
  }

  async end(): Promise<void> {
    this.ended++;
    this.close(DisconnectReason.connectionClosed);
  }

  async logout(): Promise<void> {
    this.loggedOut++;
    this.close(DisconnectReason.loggedOut);
  }

  async sendMessage(jid: string, content: Record<string, unknown>, options: Record<string, unknown>) {
    this.sent.push({ jid, content, options });
    return { key: { id: `MOCK${this.sent.length}`, remoteJid: jid, fromMe: true }, messageTimestamp: 1_790_000_000 };
  }

  async onWhatsApp(...numbers: string[]) {
    if (numbers.some((n) => n.endsWith('99'))) throw new Error('rate-overlimit');
    return numbers.filter((n) => !n.endsWith('0')).map((n) => ({ jid: `${n}@s.whatsapp.net`, exists: true }));
  }

  async sendPresenceUpdate(state: string, jid?: string) {
    this.presences.push({ state, ...(jid ? { jid } : {}) });
  }

  async readMessages(keys: unknown[]) {
    this.reads.push(...keys);
  }

  async requestPairingCode() {
    return 'ABCD1234';
  }

  async getBusinessProfile() {
    return { description: 'مطور عقاري', category: 'Real Estate', email: undefined, website: ['https://x.example'], business_hours: {} };
  }

  async fetchStatus() {
    return [{ id: 'x', status: { status: 'نبني المستقبل', setAt: new Date() } }];
  }

  async profilePictureUrl() {
    throw new Error('not-authorized');
  }

  async updateMediaMessage(m: unknown) {
    return m;
  }
}

interface Harness {
  driver: BaileysDriver;
  sockets: MockSocket[];
  changes: { id: string; change: ConnectionChange }[];
  events: { type: string; id: string; payload: Record<string, unknown> }[];
  authDir: string;
  paired: { value: boolean };
}

function harness(): Harness {
  const dir = makeTempDir();
  dirs.push(dir);
  const config = loadConfig(
    { GATEWAY_TOKEN: 't', WEBHOOK_SECRET: 's', GATEWAY_DATA_DIR: join(dir, 'data'), GATEWAY_AUTH_DIR: join(dir, 'auth') },
    { reconnectBackoffMs: [30, 60], checkChunkPauseMs: 0 },
  );
  const changes: Harness['changes'] = [];
  const events: Harness['events'] = [];
  const host: DriverHost = {
    config,
    log: createLogger('silent'),
    connection: (id, change) => changes.push({ id, change }),
    emit: (type, id, payload) => events.push({ type, id, payload }),
    accountIndex: () => 0,
  };
  const sockets: MockSocket[] = [];
  const paired = { value: true };
  const factory: SocketFactory = async (ctx) => {
    mkdirSync(ctx.authPath, { recursive: true });
    writeFileSync(join(ctx.authPath, 'creds.json'), JSON.stringify({ account: paired.value ? {} : undefined }));
    const sock = new MockSocket();
    sockets.push(sock);
    return { sock: sock as unknown as WASocket, saveCreds: async () => undefined, isPaired: () => paired.value };
  };
  return { driver: new BaileysDriver(host, { socketFactory: factory }), sockets, changes, events, authDir: config.authDir, paired };
}

const states = (h: Harness): string[] => h.changes.map((c) => c.change.state);

async function connected(h: Harness, id = 'acc1'): Promise<MockSocket> {
  await h.driver.connect(id, { method: 'qr' });
  const sock = h.sockets.at(-1)!;
  sock.open();
  await waitFor(() => h.driver.isOpen(id));
  return sock;
}

function inbound(partial: Partial<WAMessage> & { message: proto.IMessage }): WAMessage {
  return {
    key: { remoteJid: '966500000001@s.whatsapp.net', fromMe: false, id: 'IN1' },
    messageTimestamp: 1_790_000_100,
    pushName: 'م. خالد',
    ...partial,
  } as WAMessage;
}

describe('pure helpers', () => {
  it('maps WhatsApp message statuses', () => {
    const S = proto.WebMessageInfo.Status;
    expect(mapStatus(S.SERVER_ACK)).toBe('sent');
    expect(mapStatus(S.DELIVERY_ACK)).toBe('delivered');
    expect(mapStatus(S.READ)).toBe('read');
    expect(mapStatus(S.PLAYED)).toBe('played');
    expect(mapStatus(S.ERROR)).toBe('failed');
    expect(mapStatus(S.PENDING)).toBeNull();
    expect(phoneFromUserId('966511112222:7@s.whatsapp.net')).toBe('+966511112222');
  });

  it('classifies socket closes', () => {
    expect(classifyClose(DisconnectReason.loggedOut, true).action).toBe('logged_out');
    expect(classifyClose(DisconnectReason.restartRequired, true).action).toBe('restart');
    expect(classifyClose(DisconnectReason.connectionReplaced, true)).toEqual({ action: 'stop', reason: 'connection_replaced' });
    expect(classifyClose(DisconnectReason.forbidden, true).action).toBe('stop');
    expect(classifyClose(DisconnectReason.connectionLost, true)).toEqual({ action: 'reconnect', reason: 'connection_lost' });
    expect(classifyClose(undefined, true).action).toBe('reconnect');
    expect(classifyClose(DisconnectReason.timedOut, false)).toEqual({ action: 'stop', reason: 'qr_timeout' });
  });

  it('describes text, captions, media, quotes, reactions and protocol messages', () => {
    expect(describeMessage(inbound({ message: { conversation: 'مرحبا' } }))).toMatchObject({ kind: 'message', text: 'مرحبا', contentType: 'conversation' });
    expect(
      describeMessage(inbound({ message: { extendedTextMessage: { text: 'رد', contextInfo: { stanzaId: 'OUT9' } } } })),
    ).toMatchObject({ text: 'رد', quoted: 'OUT9' });
    expect(
      describeMessage(inbound({ message: { ephemeralMessage: { message: { imageMessage: { caption: 'صورة', mimetype: 'image/jpeg', fileLength: 1234 } } } } })),
    ).toMatchObject({ kind: 'message', text: 'صورة', media: { kind: 'image', mime: 'image/jpeg', size: 1234 } });
    expect(
      describeMessage(inbound({ message: { documentWithCaptionMessage: { message: { documentMessage: { caption: 'ملف', fileName: 'a.pdf', mimetype: 'application/pdf' } } } } })),
    ).toMatchObject({ text: 'ملف', media: { kind: 'document', file_name: 'a.pdf' } });
    expect(describeMessage(inbound({ message: { audioMessage: { mimetype: 'audio/ogg; codecs=opus', seconds: 7, ptt: true } } }))).toMatchObject({
      media: { kind: 'audio', seconds: 7, ptt: true },
    });
    expect(describeMessage(inbound({ message: { reactionMessage: { key: { id: 'OUT1' }, text: '👍' } } }))).toEqual({
      kind: 'reaction',
      contentType: 'reactionMessage',
      target: 'OUT1',
      emoji: '👍',
    });
    expect(describeMessage(inbound({ message: { protocolMessage: { type: 3 } } })).kind).toBe('skip');
    expect(describeMessage(inbound({ message: {} })).kind).toBe('skip');
  });
});

describe('BaileysDriver with a mocked socket', () => {
  it('emits the QR as a PNG data URL, then connected with the phone number', async () => {
    const h = harness();
    await h.driver.connect('acc1', { method: 'qr' });
    const sock = h.sockets[0]!;
    sock.ev.emit('connection.update', { qr: '2@abc,def,ghi' });
    await waitFor(() => h.changes.find((c) => c.change.state === 'qr'));
    expect(h.changes.find((c) => c.change.state === 'qr')!.change.qr).toMatch(/^data:image\/png;base64,/);
    sock.open();
    await waitFor(() => h.driver.isOpen('acc1'));
    expect(h.changes.at(-1)!.change).toMatchObject({ state: 'connected', phone: '+966511112222', name: 'Demo Sales', platform: 'smbi' });
    expect(states(h)).toEqual(['connecting', 'qr', 'connected']);
    await h.driver.connect('acc1', { method: 'qr' }); // double connect is a no-op
    expect(h.sockets).toHaveLength(1);
    await h.driver.shutdown();
  });

  it('reconnects with backoff after a dropped connection and resets the attempt counter on open', async () => {
    const h = harness();
    const sock = await connected(h);
    sock.close(DisconnectReason.connectionLost);
    expect(h.changes.at(-1)!.change).toMatchObject({ state: 'connecting', reason: 'connection_lost', status_code: 408 });
    await waitFor(() => h.sockets.length === 2, 2000);
    h.sockets[1]!.close(DisconnectReason.connectionClosed);
    await waitFor(() => h.sockets.length === 3, 2000);
    h.sockets[2]!.open();
    await waitFor(() => h.driver.isOpen('acc1'));
    expect(states(h).slice(-1)).toEqual(['connected']);
    await h.driver.shutdown();
  });

  it('restarts immediately on restartRequired (after pairing)', async () => {
    const h = harness();
    await h.driver.connect('acc1', { method: 'qr' });
    h.sockets[0]!.close(DisconnectReason.restartRequired);
    await waitFor(() => h.sockets.length === 2, 500);
    expect(h.changes.at(-1)!.change).toMatchObject({ state: 'connecting', reason: 'restart_required', retry_in_s: 0 });
    await h.driver.shutdown();
  });

  it('on loggedOut: status logged_out, auth folder wiped, no reconnect', async () => {
    const h = harness();
    const sock = await connected(h);
    expect(existsSync(join(h.authDir, 'acc1', 'creds.json'))).toBe(true);
    sock.close(DisconnectReason.loggedOut);
    await waitFor(() => h.changes.find((c) => c.change.state === 'logged_out'));
    await new Promise((r) => setTimeout(r, 100));
    expect(h.sockets).toHaveLength(1);
    expect(existsSync(join(h.authDir, 'acc1'))).toBe(false);
    expect(h.driver.isActive('acc1')).toBe(false);
  });

  it('stops (no reconnect loop) when the QR is never scanned', async () => {
    const h = harness();
    h.paired.value = false;
    await h.driver.connect('acc1', { method: 'qr' });
    h.sockets[0]!.close(DisconnectReason.timedOut);
    expect(h.changes.at(-1)!.change).toMatchObject({ state: 'disconnected', reason: 'qr_timeout', final: true });
    await new Promise((r) => setTimeout(r, 100));
    expect(h.sockets).toHaveLength(1);
    expect(h.driver.isActive('acc1')).toBe(false);
  });

  it('disconnect ends the socket quietly; logout logs out and wipes the session', async () => {
    const h = harness();
    const sock = await connected(h);
    await h.driver.disconnect('acc1');
    expect(sock.ended).toBe(1);
    expect(states(h).slice(-1)).toEqual(['disconnected']);
    expect(existsSync(join(h.authDir, 'acc1', 'creds.json'))).toBe(true);
    const sock2 = await connected(h);
    await h.driver.logout('acc1');
    expect(sock2.loggedOut).toBe(1);
    expect(states(h).slice(-2)).toEqual(['logged_out', 'disconnected']);
    expect(existsSync(join(h.authDir, 'acc1'))).toBe(false);
  });

  it('requests a pairing code once the socket is ready and formats it', async () => {
    const h = harness();
    h.paired.value = false;
    const pending = h.driver.pair('acc1', '+966511112222');
    await waitFor(() => h.sockets.length === 1);
    h.sockets[0]!.ev.emit('connection.update', { qr: 'ref' });
    await expect(pending).resolves.toBe('ABCD-1234');
    expect(h.changes.some((c) => c.change.state === 'qr' && c.change.qr)).toBe(false); // no QR frames in pairing mode
    expect(h.changes.at(-1)!.change).toMatchObject({ state: 'qr', pairing_code: 'ABCD-1234' });
    await h.driver.shutdown();
  });

  it('translates inbound messages (LID mapped to the phone JID), own messages, reactions and skips groups', async () => {
    const h = harness();
    const sock = await connected(h);
    sock.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [
        inbound({ message: { extendedTextMessage: { text: 'مهتم', contextInfo: { stanzaId: 'MOCK1' } } } }),
        inbound({
          key: { remoteJid: '5551234@lid', remoteJidAlt: '966500000077@s.whatsapp.net', fromMe: false, id: 'IN2' } as WAMessage['key'],
          message: { conversation: 'من LID' },
        }),
        inbound({ key: { remoteJid: '5559999@lid', fromMe: false, id: 'IN3' }, message: { conversation: 'mapped' } }),
        inbound({ key: { remoteJid: '120363000000000000@g.us', fromMe: false, id: 'G1' }, message: { conversation: 'group' } }),
        inbound({ key: { remoteJid: '966500000001@s.whatsapp.net', fromMe: true, id: 'ME1' }, message: { conversation: 'from phone' } }),
        inbound({ key: { remoteJid: '966500000001@s.whatsapp.net', fromMe: false, id: 'R1' }, message: { reactionMessage: { key: { id: 'MOCK1' }, text: '❤️' } } }),
        inbound({ key: { remoteJid: '966500000001@s.whatsapp.net', fromMe: false, id: 'P1' }, message: { protocolMessage: { type: 0 } } }),
      ],
    });
    sock.ev.emit('messages.upsert', { type: 'append', messages: [inbound({ key: { remoteJid: '966500000001@s.whatsapp.net', id: 'OLD' }, message: { conversation: 'history' } })] });
    await waitFor(() => h.events.length >= 5);
    await new Promise((r) => setTimeout(r, 50));
    expect(h.events.map((e) => e.type)).toEqual(['message.received', 'message.received', 'message.received', 'message.sent_elsewhere', 'message.reaction']);
    expect(h.events[0]!.payload).toMatchObject({
      wa_message_id: 'IN1',
      jid: '966500000001@s.whatsapp.net',
      from_me: false,
      push_name: 'م. خالد',
      timestamp: 1_790_000_100,
      text: 'مهتم',
      quoted_wa_message_id: 'MOCK1',
      raw: { key: { remoteJid: '966500000001@s.whatsapp.net', id: 'IN1', fromMe: false }, type: 'extendedTextMessage' },
    });
    expect(h.events[1]!.payload).toMatchObject({ jid: '966500000077@s.whatsapp.net', lid: '5551234@lid', text: 'من LID' });
    expect(h.events[2]!.payload).toMatchObject({ jid: '966500000055@s.whatsapp.net', lid: '5559999@lid' });
    expect(h.events[3]!.payload).toMatchObject({ wa_message_id: 'ME1', from_me: true, text: 'from phone', push_name: null });
    expect(h.events[4]!.payload).toMatchObject({ target_wa_message_id: 'MOCK1', emoji: '❤️', removed: false });
    await h.driver.shutdown();
  });

  it('reports media errors without dropping the message', async () => {
    const h = harness();
    const sock = await connected(h);
    sock.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [
        inbound({ key: { remoteJid: '966500000001@s.whatsapp.net', fromMe: false, id: 'BIG' }, message: { videoMessage: { mimetype: 'video/mp4', fileLength: 40 * 1024 * 1024, caption: 'فيديو' } } }),
        inbound({ key: { remoteJid: '966500000001@s.whatsapp.net', fromMe: false, id: 'BROKEN' }, message: { imageMessage: { mimetype: 'image/jpeg', fileLength: 10 } } }),
      ],
    });
    await waitFor(() => h.events.length === 2, 5000);
    expect(h.events[0]!.payload).toMatchObject({ text: 'فيديو', media: { kind: 'video', mime: 'video/mp4' }, media_error: 'too_large' });
    expect(h.events[1]!.payload).toMatchObject({ media: { kind: 'image' }, media_error: expect.any(String) });
    await h.driver.shutdown();
  });

  it('maps status updates once per status, contacts on change, and incoming call offers', async () => {
    const h = harness();
    const sock = await connected(h);
    const S = proto.WebMessageInfo.Status;
    const key = { remoteJid: '966500000001@s.whatsapp.net', fromMe: true, id: 'MOCK1' };
    sock.ev.emit('messages.update', [
      { key, update: { status: S.SERVER_ACK } },
      { key, update: { status: S.DELIVERY_ACK, messageTimestamp: 1_790_000_200 } },
      { key, update: { status: S.DELIVERY_ACK } },
      { key, update: { status: S.READ } },
      { key, update: { status: S.PENDING } },
      { key: { ...key, remoteJid: '120363000000000000@g.us' }, update: { status: S.READ } },
    ]);
    sock.ev.emit('contacts.upsert', [{ id: '966500000001@s.whatsapp.net', notify: 'Khalid', verifiedName: 'شركة البناء' }]);
    sock.ev.emit('contacts.update', [{ id: '966500000001@s.whatsapp.net', notify: 'Khalid' }]);
    sock.ev.emit('call', [
      { chatId: 'x', from: '966500000001@s.whatsapp.net', id: 'CALL1', date: new Date(1_790_000_300_000), status: 'offer', offline: false, isVideo: false },
      { chatId: 'x', from: '966500000001@s.whatsapp.net', id: 'CALL1', date: new Date(), status: 'terminate', offline: false },
    ]);
    await waitFor(() => h.events.length >= 5);
    await new Promise((r) => setTimeout(r, 50));
    const statuses = h.events.filter((e) => e.type === 'message.status');
    expect(statuses.map((e) => e.payload.status)).toEqual(['sent', 'delivered', 'read']);
    expect(statuses[1]!.payload).toMatchObject({ wa_message_id: 'MOCK1', jid: '966500000001@s.whatsapp.net', from_me: true, timestamp: 1_790_000_200 });
    const contacts = h.events.filter((e) => e.type === 'contact.update');
    expect(contacts).toHaveLength(1);
    expect(contacts[0]!.payload).toMatchObject({ jid: '966500000001@s.whatsapp.net', notify: 'Khalid', verified_name: 'شركة البناء' });
    const calls = h.events.filter((e) => e.type === 'call.received');
    expect(calls).toEqual([
      { type: 'call.received', id: 'acc1', payload: { jid: '966500000001@s.whatsapp.net', call_id: 'CALL1', is_video: false, offline: false, timestamp: 1_790_000_300 } },
    ]);
    const profile = await h.driver.profile('acc1', '966500000001@s.whatsapp.net');
    expect(profile).toMatchObject({ business_name: 'شركة البناء', about: 'نبني المستقبل', name: 'Khalid', picture_url: null, is_business: true });
    await h.driver.shutdown();
  });

  it('builds sends: text without link preview, documents with file name, quoted replies, read keys', async () => {
    const h = harness();
    const sock = await connected(h);
    const text = await h.driver.send('acc1', { jid: '966500000001@s.whatsapp.net', text: 'https://memar.example', quoted: { wa_message_id: 'IN-X', text: 'سؤال' } });
    expect(text).toEqual({ wa_message_id: 'MOCK1', timestamp: 1_790_000_000 });
    expect(sock.sent[0]!.content).toEqual({ text: 'https://memar.example', linkPreview: null });
    expect(sock.sent[0]!.options.quoted).toMatchObject({ key: { id: 'IN-X', fromMe: false }, message: { conversation: 'سؤال' } });
    await h.driver.send('acc1', { jid: '966500000001@s.whatsapp.net', media: { path: 'E:\\x\\a.pdf', mime: 'application/pdf', caption: 'العرض' } });
    expect(sock.sent[1]!.content).toEqual({ document: { url: 'E:\\x\\a.pdf' }, mimetype: 'application/pdf', fileName: 'a.pdf', caption: 'العرض' });
    await h.driver.send('acc1', { jid: '966500000001@s.whatsapp.net', media: { path: 'E:\\x\\v.ogg', mime: 'audio/ogg' } });
    expect(sock.sent[2]!.content).toEqual({ audio: { url: 'E:\\x\\v.ogg' }, mimetype: 'audio/ogg', ptt: false });
    await h.driver.send('acc1', { jid: '966500000001@s.whatsapp.net', text: 'reply', quoted: { wa_message_id: 'MOCK1' } });
    expect((sock.sent[3]!.options.quoted as WAMessage).key.fromMe).toBe(true); // found in the recent-message cache
    await h.driver.read('acc1', '966500000001@s.whatsapp.net', ['IN7']);
    expect(sock.reads).toEqual([{ remoteJid: '966500000001@s.whatsapp.net', id: 'IN7', fromMe: false }]);
    await h.driver.presence('acc1', '966500000001@s.whatsapp.net', 'composing');
    await h.driver.presence('acc1', '966500000001@s.whatsapp.net', 'available');
    expect(sock.presences).toEqual([{ state: 'composing', jid: '966500000001@s.whatsapp.net' }, { state: 'available' }]);
    await h.driver.shutdown();
    await expect(h.driver.send('acc1', { jid: '966500000001@s.whatsapp.net', text: 'x' })).rejects.toMatchObject({ status: 503, code: 'not_connected' });
  });

  it('checks numbers in chunks of 20 and tolerates a failing chunk', async () => {
    const h = harness();
    await connected(h);
    const phones = Array.from({ length: 45 }, (_, i) => `+9665000001${String(i).padStart(2, '0')}`);
    const results = await h.driver.check('acc1', phones);
    expect(results).toHaveLength(45);
    expect(results[1]).toEqual({ phone: '+966500000101', exists: true, jid: '966500000101@s.whatsapp.net' });
    expect(results[10]).toEqual({ phone: '+966500000110', exists: false, jid: null });
    // the mocked onWhatsApp rejects any chunk containing a number ending in 99 (e.g. rate limit)
    const failing = await h.driver.check('acc1', ['+966500000199', '+966500000201']);
    expect(failing).toEqual([
      { phone: '+966500000199', exists: null, jid: null, error: 'check_failed' },
      { phone: '+966500000201', exists: null, jid: null, error: 'check_failed' },
    ]);
    await h.driver.shutdown();
  });
});
