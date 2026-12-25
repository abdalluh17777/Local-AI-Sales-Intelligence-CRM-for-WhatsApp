"""WhatsApp integration: gateway client, webhook receiver, inbox, verification, blocklist, AI hooks.

See README.md in this folder. Importing the package registers the gateway health check and its startup hook;
routers live in ``app.wa.routers`` and are mounted automatically.
"""

from __future__ import annotations

from app.wa import gateway, hooks  # noqa: F401  (registers health + startup, hook registry)
