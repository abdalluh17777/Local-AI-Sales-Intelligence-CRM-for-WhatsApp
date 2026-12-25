"""AI layer and team memory (SPEC sections 8 and 16).

Imported automatically at app creation (``app.core.plugins``). Importing the submodules below registers:
* startup: the ``ollama`` health component and the first-run import of ``knowledge\\`` into memory;
* startup: the WhatsApp hooks (``app.wa.hooks``) when that package exists;
* startup/shutdown: the model keeper (``keeper.py``: loads the model on the GPU and keeps it loaded);
* routers in ``app/ai/routers`` (mounted by the plugin loader).

See ``app/ai/README.md``.
"""

from app.ai import hooks, keeper, startup  # noqa: F401  (register startup/shutdown hooks)
