"""Mounts ``/api/reports/*``. The endpoints live in ``app.reports``; this module only exposes its router
so that the ``app.routers`` auto-discovery mounts it (``app.reports`` is not in the plugin package list)."""

from __future__ import annotations

from app.reports.router import router

__all__ = ["router"]
