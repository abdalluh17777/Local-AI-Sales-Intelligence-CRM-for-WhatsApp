# Security

## Reporting a vulnerability

Please do not open a public issue. Use **Security › Report a vulnerability** on the GitHub repository, and include the steps to
reproduce and the impact you expect.

## Running it safely

- The API listens on `127.0.0.1` until an admin turns on LAN access. It is designed for a trusted private network, not for
  the public internet. The gateway always stays on `127.0.0.1`.
- `gateway/auth/` holds the WhatsApp session keys. Anyone who copies it can act as the linked number. `start.ps1` restricts
  the folder to the current Windows user.
- `data/secrets.json` holds the session secrets and the SMTP password. Backups contain the database and, by default, the
  WhatsApp session, so protect them like the originals.
- All of these paths are in `.gitignore`. Check `git status` before the first push of a fork that has been used with real data.
- The demo account's password is public. Never use the demo database for real customers.
