// Development stand-in for the API's webhook (POST /internal/wa/events). Prints every event the gateway
// delivers, checks its HMAC signature, and answers 200 (or SINK_STATUS to simulate an API failure).
//   npm run sink                       listens on 127.0.0.1:18820
//   $env:API_WEBHOOK_URL = "http://127.0.0.1:18820/internal/wa/events"; npm run dev   (in another window)
// Secret: WEBHOOK_SECRET, else webhook_secret from <SALESAI_ROOT>\data\secrets.json. Writes nothing to disk.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.env.SALESAI_ROOT || fileURLToPath(new URL('../../', import.meta.url));
let secret = process.env.WEBHOOK_SECRET || '';
const port = Number(process.env.SINK_PORT || 18820);
const status = Number(process.env.SINK_STATUS || 200);

// read lazily: the gateway creates data\secrets.json on its first start, possibly after this sink started
const loadSecret = () => {
  if (secret) return secret;
  try {
    secret = JSON.parse(readFileSync(join(root, 'data', 'secrets.json'), 'utf8').replace(/^\uFEFF/, '')).webhook_secret || '';
  } catch {
    /* not created yet */
  }
  return secret;
};

// signature = HMAC-SHA256 over "<X-Gateway-Timestamp>.<raw body>"
const verify = (raw, header, timestamp) => {
  if (!loadSecret() || typeof header !== 'string' || typeof timestamp !== 'string') return 'unchecked';
  const mac = createHmac('sha256', secret).update(`${timestamp}.`, 'utf8').update(raw, 'utf8').digest('hex');
  const expected = Buffer.from('sha256=' + mac);
  const got = Buffer.from(header);
  return expected.length === got.length && timingSafeEqual(expected, got) ? 'ok' : 'BAD';
};

const shorten = (value) =>
  JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === 'string' && v.startsWith('data:image/') ? `${v.slice(0, 40)}... (${v.length} chars)` : v)));

createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    let event;
    try {
      event = JSON.parse(raw);
    } catch {
      event = { raw };
    }
    const line = {
      signature: verify(raw, req.headers['x-gateway-signature'], req.headers['x-gateway-timestamp']),
      event_id: req.headers['x-gateway-event-id'],
      type: event.type,
      account_id: event.account_id,
      payload: shorten(event.payload),
    };
    console.log(JSON.stringify(line));
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end('{}');
  });
}).listen(port, '127.0.0.1', () => console.error(`webhook sink on http://127.0.0.1:${port}/internal/wa/events (answers ${status})`));
