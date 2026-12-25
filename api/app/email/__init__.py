"""E-mail: SMTP settings in ``data/secrets.json`` (``smtp``), AI e-mail drafts (job ``email_draft``,
suggestion kind ``email``), sending with ``aiosmtplib`` (activity ``email``), and a ``mailto:`` fallback.

Named ``app.email``; inside it the standard library is still imported as ``email`` (absolute imports).
"""

from __future__ import annotations

from app.email.api import router  # noqa: F401  (mounted under /api by app.core.plugins)
