"""Campaigns, templates, sequences and the dispatcher. See README.md in this folder.

The package import stays light (other modules import ``app.campaigns.*`` freely); the dispatcher module is
loaded by the startup hook.
"""

from __future__ import annotations

from typing import Any

from app.core import plugins


@plugins.on_startup
async def start_dispatcher(app: Any) -> None:
    from app.campaigns import dispatcher

    await dispatcher.start(app)


@plugins.on_shutdown
async def stop_dispatcher() -> None:
    from app.campaigns import dispatcher

    await dispatcher.stop()
