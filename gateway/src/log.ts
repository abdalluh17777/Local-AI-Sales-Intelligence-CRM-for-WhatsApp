// pino JSON logging to stdout (the launcher redirects it to data\logs\gateway.log).
// Tokens and secrets are redacted; message bodies are only ever logged at debug level by the drivers.
import { pino, type Logger } from 'pino';

export type { Logger };

export function createLogger(level: string): Logger {
  return pino({
    level,
    base: { svc: 'gateway' },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: [
        'req.headers["x-gateway-token"]',
        'headers["x-gateway-token"]',
        'token',
        'secret',
        'gateway_token',
        'webhook_secret',
        'session_secret',
        '*.token',
        '*.secret',
      ],
      censor: '[redacted]',
    },
  });
}
