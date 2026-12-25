"""Switch that keeps the inbound voice-note hook quiet while another package's tests run (same rule as
``app.ai.runtime.AUTO_HOOKS``): ``None`` = active except under pytest; this package's tests set it to True."""

from __future__ import annotations

import os

AUTO_HOOKS: bool | None = None


def hooks_active() -> bool:
    if AUTO_HOOKS is not None:
        return AUTO_HOOKS
    return "PYTEST_CURRENT_TEST" not in os.environ
