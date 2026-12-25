// HTTP contract tests against the fake driver (FAKE_WA=1, FAKE_FAST=1) with a signature-checking webhook sink.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FAKE_PAIRING_CODE, FAKE_REPLIES, type FakeDriver } from '../src/fake.js';
import {
  TOKEN,
  WebhookSink,
  connectedAccount,
  removeTempDir,
  startGateway,
  waitFor,
  type TestGateway,
} from './helpers.js';

let sink: WebhookSink;
let t: TestGateway;

beforeAll(async () => {
  sink = new WebhookSink();
  await sink.start();
  t = await startGateway(sink.url);
});

afterAll(async () => {
  await t?.close();
  await sink?.stop();
  if (t) removeTempDir(t.dir);
});

const statusesOf = (id: string, waMessageId: string): string[] =>
  sink
    .ofType('message.status', id)
    .filter((e) => e.payload.wa_message_id === waMessageId)
    .map((e) => e.payload.status as string);

describe('health and auth', () => {
  it('GET /health is public and has the documented shape', async () => {
    const res = await t.api('GET', '/health', undefined, null);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, fake: true, driver: 'fake', version: '0.1.0' });
    expect(typeof res.body.uptime_s).toBe('number');
    expect(Array.isArray(res.body.accounts)).toBe(true);
    expect(res.body.outbox).toMatchObject({ pending: expect.any(Number), dead: expect.any(Number) });
  });

  it('rejects requests without or with a wrong X-Gateway-Token (401)', async () => {
    const missing = await t.api('GET', '/accounts', undefined, null);
    expect(missing.status).toBe(401);
    expect(missing.body).toEqual({ error: { code: 'unauthorized', message: expect.any(String) } });
    const wrong = await t.api('POST', '/accounts', { label: 'x' }, 'not-the-token');
    expect(wrong.status).toBe(401);
    const right = await t.api('GET', '/accounts', undefined, TOKEN);
    expect(right.status).toBe(200);
  });

  it('answers unknown routes and accounts with 404 in the error format', async () => {
    const route = await t.api('GET', '/nope');
    expect(route.status).toBe(404);
    expect(route.body.error.code).toBe('not_found');
    const account = await t.api('GET', '/accounts/zzzzzzzz/status');
    expect(account.status).toBe(404);
    expect(account.body.error.code).toBe('account_not_found');
  });
});

describe('accounts', () => {
  it('creates, lists and deletes an account', async () => {
    const created = await t.api('POST', '/accounts', { label: 'رقم المبيعات' });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ id: expect.stringMatching(/^[a-z0-9]{8}$/), label: 'رقم المبيعات', phone: null, status: 'disconnected' });
    const list = await t.api('GET', '/accounts');
    expect(list.body).toContainEqual(created.body);
    const del = await t.api('DELETE', `/accounts/${created.body.id}`);
    expect(del.status).toBe(204);
    const after = await t.api('GET', `/accounts/${created.body.id}/status`);
    expect(after.status).toBe(404);
  });

  it('accepts a caller-chosen id and refuses duplicates (409)', async () => {
    const a = await t.api('POST', '/accounts', { label: 'A', id: 'API_ULID_01' });
    expect(a.status).toBe(201);
    expect(a.body.id).toBe('API_ULID_01');
    const b = await t.api('POST', '/accounts', { label: 'B', id: 'API_ULID_01' });
    expect(b.status).toBe(409);
    expect(b.body.error.code).toBe('account_exists');
  });

  it('validates bodies with 400 invalid_request', async () => {
    const res = await t.api('POST', '/accounts', { label: '' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_request');
    const bad = await t.api('POST', '/accounts', '{not json');
    expect(bad.status).toBe(400);
  });

  it('accepts empty bodies with any content type and refuses non-JSON bodies with 415', async () => {
    const { body: a } = await t.api('POST', '/accounts', { label: 'ctype' });
    const form = await fetch(`${t.base}/accounts/${a.id}/disconnect`, {
      method: 'POST',
      headers: { 'x-gateway-token': TOKEN, 'content-type': 'application/x-www-form-urlencoded' },
    });
    expect(form.status).toBe(200);
    const noType = await fetch(`${t.base}/accounts/${a.id}/disconnect`, { method: 'POST', headers: { 'x-gateway-token': TOKEN } });
    expect(noType.status).toBe(200);
    const text = await fetch(`${t.base}/accounts`, {
      method: 'POST',
      headers: { 'x-gateway-token': TOKEN, 'content-type': 'text/plain' },
      body: 'label=x',
    });
    expect(text.status).toBe(415);
    expect(((await text.json()) as { error: { code: string } }).error.code).toBe('unsupported_media_type');
  });

  it('refuses to delete a connected account (409)', async () => {
    const id = await connectedAccount(t, sink, 'busy');
    const res = await t.api('DELETE', `/accounts/${id}`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('account_busy');
  });
});

describe('connection lifecycle', () => {
  it('connect emits a QR data URL, serves it on /qr while pending, then connects', async () => {
    // a separate gateway at normal fake speed so the QR stays pending for 1.5 s
    const slowSink = new WebhookSink();
    await slowSink.start();
    const slow = await startGateway(slowSink.url, { env: { FAKE_FAST: '0' } });
    try {
      const { body: account } = await slow.api('POST', '/accounts', { label: 'QR' });
      const connect = await slow.api('POST', `/accounts/${account.id}/connect`, { method: 'qr' });
      expect(connect.status).toBe(200);
      expect(connect.body.status).toBe('qr');
      const qr = await slow.api('GET', `/accounts/${account.id}/qr`);
      expect(qr.body.qr).toMatch(/^data:image\/png;base64,/);
      expect(Date.parse(qr.body.expires_at)).toBeGreaterThan(Date.now());
      const qrEvent = await slowSink.waitFor(() =>
        slowSink.ofType('connection.update', account.id).find((e) => e.payload.state === 'qr'),
      );
      expect(qrEvent.payload.qr).toBe(qr.body.qr);
      const connected = await slowSink.waitFor(
        () => slowSink.ofType('connection.update', account.id).find((e) => e.payload.state === 'connected'),
        5000,
      );
      expect(connected.payload).toMatchObject({ account_id: account.id, phone: '+966500000000' });
      const after = await slow.api('GET', `/accounts/${account.id}/qr`);
      expect(after.body).toMatchObject({ qr: null, expires_at: null });
      const states = slowSink.ofType('connection.update', account.id).map((e) => e.payload.state);
      expect(states).toEqual(['qr', 'connected']);
    } finally {
      await slow.close();
      await slowSink.stop();
      removeTempDir(slow.dir);
    }
  });

  it('is idempotent while connected and reports status details', async () => {
    const id = await connectedAccount(t, sink, 'status');
    const qrEvents = sink.ofType('connection.update', id).filter((e) => e.payload.state === 'qr').length;
    const again = await t.api('POST', `/accounts/${id}/connect`, {});
    expect(again.body).toEqual({ status: 'connected' });
    await new Promise((r) => setTimeout(r, 150));
    expect(sink.ofType('connection.update', id).filter((e) => e.payload.state === 'qr').length).toBe(qrEvents);
    const status = await t.api('GET', `/accounts/${id}/status`);
    expect(status.body).toMatchObject({ status: 'connected', phone: expect.stringMatching(/^\+9665000000\d\d$/), platform: 'fake', last_error: null });
    expect(Date.parse(status.body.last_connected_at)).not.toBeNaN();
  });

  it('disconnect keeps the session; logout emits logged_out then disconnected', async () => {
    const id = await connectedAccount(t, sink, 'lifecycle');
    const disc = await t.api('POST', `/accounts/${id}/disconnect`);
    expect(disc.body).toEqual({ status: 'disconnected' });
    await sink.waitFor(() => sink.ofType('connection.update', id).find((e) => e.payload.state === 'disconnected'));
    await t.api('POST', `/accounts/${id}/connect`);
    await sink.waitFor(() => sink.ofType('connection.update', id).filter((e) => e.payload.state === 'connected').length === 2);
    const out = await t.api('POST', `/accounts/${id}/logout`);
    expect(out.body).toEqual({ status: 'disconnected' });
    const states = await sink.waitFor(() => {
      const s = sink.ofType('connection.update', id).map((e) => e.payload.state);
      return s.includes('logged_out') ? s : undefined;
    });
    expect(states.slice(-2)).toEqual(['logged_out', 'disconnected']);
    const del = await t.api('DELETE', `/accounts/${id}`);
    expect(del.status).toBe(204);
  });

  it('pairing: connect with method pairing + phone returns a code, /pair too', async () => {
    const { body: a } = await t.api('POST', '/accounts', { label: 'pair' });
    const res = await t.api('POST', `/accounts/${a.id}/connect`, { method: 'pairing', phone: '+966500000123' });
    expect(res.status).toBe(200);
    expect(res.body.pairing_code).toBe(FAKE_PAIRING_CODE);
    const ev = await sink.waitFor(() => sink.ofType('connection.update', a.id).find((e) => e.payload.pairing_code));
    expect(ev.payload.state).toBe('qr');
    await sink.waitFor(() => sink.ofType('connection.update', a.id).find((e) => e.payload.state === 'connected'));
    const { body: b } = await t.api('POST', '/accounts', { label: 'pair2' });
    const pair = await t.api('POST', `/accounts/${b.id}/pair`, { phone: '966500000124' });
    expect(pair.body).toEqual({ code: FAKE_PAIRING_CODE });
    const badPhone = await t.api('POST', `/accounts/${b.id}/pair`, { phone: 'abc' });
    expect(badPhone.status).toBe(400);
  });
});

describe('numbers and profiles', () => {
  it('checks numbers: exists unless the last digit is 0; malformed entries are flagged', async () => {
    const id = await connectedAccount(t, sink, 'check');
    const res = await t.api('POST', `/accounts/${id}/check`, { phones: ['+966501234561', '+966501234560', 'hello'] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { phone: '+966501234561', exists: true, jid: '966501234561@s.whatsapp.net' },
      { phone: '+966501234560', exists: false, jid: null },
      { phone: 'hello', exists: null, jid: null, error: 'invalid_phone' },
    ]);
    const empty = await t.api('POST', `/accounts/${id}/check`, { phones: [] });
    expect(empty.status).toBe(400);
  });

  it('returns the business profile for numbers ending in 1, nulls otherwise', async () => {
    const id = await connectedAccount(t, sink, 'profile');
    const biz = await t.api('GET', `/accounts/${id}/profile/966500000001@s.whatsapp.net`);
    expect(biz.body).toMatchObject({
      jid: '966500000001@s.whatsapp.net',
      business_name: 'شركة تجريبية للتطوير',
      about: 'نطور مشاريع سكنية',
      name: null,
      picture_url: null,
    });
    const plain = await t.api('GET', `/accounts/${id}/profile/${encodeURIComponent('966500000002@s.whatsapp.net')}`);
    expect(plain.body).toMatchObject({ business_name: null, about: null, name: null, picture_url: null });
    const group = await t.api('GET', `/accounts/${id}/profile/123456789-123@g.us`);
    expect(group.status).toBe(400);
  });

  it('presence and read return 204', async () => {
    const id = await connectedAccount(t, sink, 'presence');
    const p = await t.api('POST', `/accounts/${id}/presence`, { jid: '966500000002@s.whatsapp.net', state: 'composing' });
    expect(p.status).toBe(204);
    const r = await t.api('POST', `/accounts/${id}/read`, { jid: '966500000002@s.whatsapp.net', wa_message_ids: ['ABC'] });
    expect(r.status).toBe(204);
    const bad = await t.api('POST', `/accounts/${id}/presence`, { jid: '966500000002@s.whatsapp.net', state: 'typing' });
    expect(bad.status).toBe(400);
  });
});

describe('sending', () => {
  it('returns 503 not_connected when the account is not connected', async () => {
    const { body: a } = await t.api('POST', '/accounts', { label: 'offline' });
    const res = await t.api('POST', `/accounts/${a.id}/send`, { jid: '966500000005@s.whatsapp.net', text: 'x' });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('not_connected');
  });

  it('send text -> status events sent, delivered, read in order', async () => {
    const id = await connectedAccount(t, sink, 'send');
    const res = await t.api('POST', `/accounts/${id}/send`, { jid: '966502220005@s.whatsapp.net', text: 'السلام عليكم' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ wa_message_id: expect.stringMatching(/^FAKE-[0-9A-Z]{26}$/), timestamp: expect.any(Number) });
    await sink.waitFor(() => statusesOf(id, res.body.wa_message_id).length === 3);
    expect(statusesOf(id, res.body.wa_message_id)).toEqual(['sent', 'delivered', 'read']);
    const ev = sink.ofType('message.status', id).find((e) => e.payload.wa_message_id === res.body.wa_message_id)!;
    expect(ev.payload).toMatchObject({ account_id: id, jid: '966502220005@s.whatsapp.net', from_me: true, timestamp: expect.any(Number) });
  });

  it('auto-reply for a number ending in 1 arrives as message.received', async () => {
    const id = await connectedAccount(t, sink, 'reply1');
    await t.api('POST', `/accounts/${id}/send`, { jid: '+966503330001', text: 'مرحبا' });
    const reply = await sink.waitFor(() =>
      sink.ofType('message.received', id).find((e) => e.payload.jid === '966503330001@s.whatsapp.net'),
    );
    expect(reply.payload).toMatchObject({
      account_id: id,
      from_me: false,
      push_name: 'عميل تجريبي',
      text: FAKE_REPLIES['1'],
      wa_message_id: expect.stringMatching(/^FAKE-IN-/),
      timestamp: expect.any(Number),
      raw: { key: { remoteJid: '966503330001@s.whatsapp.net', fromMe: false }, type: 'conversation' },
    });
  });

  it('a number ending in 7 fails with status failed / fake-failure', async () => {
    const id = await connectedAccount(t, sink, 'fail7');
    const res = await t.api('POST', `/accounts/${id}/send`, { jid: '966504440007@s.whatsapp.net', text: 'x' });
    const failed = await sink.waitFor(() =>
      sink.ofType('message.status', id).find((e) => e.payload.wa_message_id === res.body.wa_message_id),
    );
    expect(failed.payload).toMatchObject({ status: 'failed', error: 'fake-failure' });
  });

  it('a number ending in 8 stays delivered (no read receipt)', async () => {
    const id = await connectedAccount(t, sink, 'stay8');
    const res = await t.api('POST', `/accounts/${id}/send`, { jid: '966504440008@s.whatsapp.net', text: 'x' });
    await sink.waitFor(() => statusesOf(id, res.body.wa_message_id).includes('delivered'));
    await new Promise((r) => setTimeout(r, 300));
    expect(statusesOf(id, res.body.wa_message_id)).toEqual(['sent', 'delivered']);
  });

  it('a number ending in 9 replies with the opt-out keyword', async () => {
    const id = await connectedAccount(t, sink, 'stop9');
    await t.api('POST', `/accounts/${id}/send`, { jid: '966505550009@s.whatsapp.net', text: 'عرض' });
    const reply = await sink.waitFor(() =>
      sink.ofType('message.received', id).find((e) => e.payload.jid === '966505550009@s.whatsapp.net'),
    );
    expect(reply.payload.text).toBe('توقف');
  });

  it('typing_ms shows composing, waits, pauses, then sends', async () => {
    const id = await connectedAccount(t, sink, 'typing');
    const driver = t.gw.driver as FakeDriver;
    const jid = '966506660005@s.whatsapp.net';
    const started = Date.now();
    const res = await t.api('POST', `/accounts/${id}/send`, { jid, text: 'لحظة', typing_ms: 400 });
    const elapsed = Date.now() - started;
    expect(res.status).toBe(200);
    expect(elapsed).toBeGreaterThanOrEqual(390);
    const presence = driver.presenceLog.filter((p) => p.account_id === id && p.jid === jid);
    expect(presence.map((p) => p.state)).toEqual(['composing', 'paused']);
    const sent = driver.sendLog.find((s) => s.wa_message_id === res.body.wa_message_id)!;
    expect(presence[1]!.at - presence[0]!.at).toBeGreaterThanOrEqual(390);
    expect(sent.at).toBeGreaterThanOrEqual(presence[1]!.at);
  });

  it('rejects media paths outside the allowed folders with 400', async () => {
    const id = await connectedAccount(t, sink, 'media-bad');
    const outside = join(t.dir, 'outside.pdf');
    writeFileSync(outside, '%PDF-1.4');
    const res = await t.api('POST', `/accounts/${id}/send`, {
      jid: '966500000005@s.whatsapp.net',
      media: { path: outside, mime: 'application/pdf' },
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('media_path_not_allowed');
    const traversal = join(t.gw.config.mediaDir, '..', 'accounts.json');
    const res2 = await t.api('POST', `/accounts/${id}/send`, {
      jid: '966500000005@s.whatsapp.net',
      media: { path: traversal, mime: 'application/json' },
    });
    expect(res2.status).toBe(400);
    const relative = await t.api('POST', `/accounts/${id}/send`, {
      jid: '966500000005@s.whatsapp.net',
      media: { path: 'media/x.pdf', mime: 'application/pdf' },
    });
    expect(relative.status).toBe(400);
  });

  it('accepts media inside gateway data\\media and data\\attachments (status only, no auto-reply)', async () => {
    const id = await connectedAccount(t, sink, 'media-ok');
    mkdirSync(t.gw.config.mediaDir, { recursive: true });
    mkdirSync(t.gw.config.attachmentsDir, { recursive: true });
    const inMedia = join(t.gw.config.mediaDir, 'brochure.pdf');
    const inAttachments = join(t.gw.config.attachmentsDir, 'photo.png');
    writeFileSync(inMedia, '%PDF-1.4');
    writeFileSync(inAttachments, 'png');
    const jid = '966507770001@s.whatsapp.net';
    const doc = await t.api('POST', `/accounts/${id}/send`, {
      jid,
      media: { path: inMedia, mime: 'application/pdf', file_name: 'عرض.pdf', caption: 'العرض' },
    });
    expect(doc.status).toBe(200);
    const img = await t.api('POST', `/accounts/${id}/send`, { jid, media: { path: inAttachments, mime: 'image/png' } });
    expect(img.status).toBe(200);
    await sink.waitFor(() => statusesOf(id, img.body.wa_message_id).length === 3);
    await new Promise((r) => setTimeout(r, 400)); // longer than the fast auto-reply delay
    expect(sink.ofType('message.received', id).filter((e) => e.payload.jid === jid)).toHaveLength(0);
    const missing = await t.api('POST', `/accounts/${id}/send`, {
      jid,
      media: { path: join(t.gw.config.mediaDir, 'nope.pdf'), mime: 'application/pdf' },
    });
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('media_not_found');
  });

  it('validates send bodies (text or media required, personal chats only)', async () => {
    const id = await connectedAccount(t, sink, 'validate');
    const none = await t.api('POST', `/accounts/${id}/send`, { jid: '966500000005@s.whatsapp.net' });
    expect(none.status).toBe(400);
    const group = await t.api('POST', `/accounts/${id}/send`, { jid: '120363000000000000@g.us', text: 'x' });
    expect(group.status).toBe(400);
    const plusPhone = await t.api('POST', `/accounts/${id}/send`, { jid: '+966500000005', text: 'x' });
    expect(plusPhone.status).toBe(200);
  });

  it('rejects bodies over 1 MB with 413', async () => {
    const id = await connectedAccount(t, sink, 'big');
    // in-process: over a socket the server may close the connection before the client has read the 413
    const res = await t.gw.app.inject({
      method: 'POST',
      url: `/accounts/${id}/send`,
      headers: { 'x-gateway-token': TOKEN },
      payload: { jid: '966500000005@s.whatsapp.net', text: 'x'.repeat(1_100_000) },
    });
    expect(res.statusCode).toBe(413);
    expect(res.json().error.code).toBe('payload_too_large');
  });

  it('fake inbound injection emits message.received (UI and API development)', async () => {
    const id = await connectedAccount(t, sink, 'inject');
    const res = await t.api('POST', `/accounts/${id}/fake/inbound`, { jid: '966508880003@s.whatsapp.net', text: 'لا أرغب' });
    expect(res.status).toBe(200);
    const ev = await sink.waitFor(() =>
      sink.ofType('message.received', id).find((e) => e.payload.wa_message_id === res.body.wa_message_id),
    );
    expect(ev.payload).toMatchObject({ text: 'لا أرغب', jid: '966508880003@s.whatsapp.net', from_me: false });
  });
});

describe('webhook signing', () => {
  it('every delivered event is signed with HMAC-SHA256 and carries id and timestamp headers', async () => {
    await waitFor(() => sink.events.length > 10);
    for (const received of sink.events) {
      expect(received.signatureValid).toBe(true);
      expect(received.headers['content-type']).toBe('application/json');
      expect(received.headers['x-gateway-event-id']).toBe(received.event.event_id);
      expect(received.headers['x-gateway-event-type']).toBe(received.event.type);
      const ts = Number(received.headers['x-gateway-timestamp']);
      expect(Math.abs(ts - Date.now() / 1000)).toBeLessThan(120);
      expect(received.event).toMatchObject({
        event_id: expect.stringMatching(/^[0-9A-Z]{26}$/),
        account_id: expect.any(String),
        at: expect.any(String),
        payload: expect.objectContaining({ account_id: received.event.account_id }),
      });
    }
  });
});
