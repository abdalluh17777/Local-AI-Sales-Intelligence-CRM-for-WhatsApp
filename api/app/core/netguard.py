"""Test isolation for every outbound HTTP client of the API.

Under ``Settings.testing`` (set by ``tests/conftest.py``) no request may reach a service that runs on
this PC for real: the CRM API (8820), the WhatsApp gateway (8821) or Ollama (11434), nor the test's
"offline" gateway URL (``OFFLINE_URL``). Every HTTP client builds its transport with
``transport_for(url)``; for such a URL it gets an in-process transport that refuses the connection at
once (the callers already handle a refused connection: the gateway client raises
``GatewayUnavailable``, the model client ``model_unavailable``, a webhook delivery is retried). Test
servers on other ports (the fake Ollama, the fake-mode gateway of the integration tests) are not
affected, and nothing changes outside tests.

Clients that use it: ``app.wa.gateway.GatewayClient``, ``app.ai.llm.LLM``,
``app.integrations.webhooks.post``. ``tests/test_misc_regressions.py`` checks each of them.
"""

from __future__ import annotations

from urllib.parse import urlparse

import httpx

from app.core.config import get_settings

LIVE_PORTS = frozenset({8820, 8821, 11434})
OFFLINE_URL = "http://127.0.0.1:9"
_LOOPBACK = {"127.0.0.1", "localhost", "::1", "0.0.0.0"}


def is_blocked(url: str) -> bool:
    """True when ``url`` must not be reached from a test process."""

    if not get_settings().testing:
        return False
    parsed = urlparse(str(url))
    host = (parsed.hostname or "").lower()
    try:
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
    except ValueError:
        return False
    if host.startswith("127.") or host in _LOOPBACK:
        return port in LIVE_PORTS or port == 9
    return False


def _refuse(request: httpx.Request) -> httpx.Response:
    raise httpx.ConnectError(f"blocked under the test settings: {request.url}", request=request)


def transport_for(url: str, given: httpx.AsyncBaseTransport | None = None) -> httpx.AsyncBaseTransport | None:
    """The transport for a client of ``url``: ``given`` (a test's mock) wins; a blocked URL gets one
    that refuses at once; otherwise None (httpx's default)."""

    if given is not None:
        return given
    return httpx.MockTransport(_refuse) if is_blocked(url) else None
