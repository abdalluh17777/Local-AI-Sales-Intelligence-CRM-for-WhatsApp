"""Routers are discovered automatically.

Every module in this package that defines ``router = APIRouter(...)`` is mounted under ``/api`` (or at the
root when the module sets ``INTERNAL = True``). No registration in ``main.py`` is needed: drop a module
here.
"""

from __future__ import annotations

import sys

from fastapi import FastAPI

from app.core.plugins import include_package_routers


def include_all(app: FastAPI) -> None:
    include_package_routers(app, sys.modules[__name__])
