"""Integrations (SPEC section 10): API tokens for the REST API, signed outbound webhooks
with a retrying delivery worker, and the website lead intake. See ``api/README.md``, section «Integrations».

``emit(session, event, payload)`` (``app.integrations.events``) is what other packages call.
"""

from __future__ import annotations

from app.core import plugins
from app.integrations import events, webhooks  # noqa: F401  (registers the commit listeners)


@plugins.on_startup
async def _start_webhook_worker() -> None:
    await webhooks.start()


@plugins.on_shutdown
async def _stop_webhook_worker() -> None:
    await webhooks.stop()
