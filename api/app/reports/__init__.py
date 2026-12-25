"""Reports (SPEC section 10 «Reports»): read-only aggregates served at ``/api/reports/*``.

The package is mounted through ``app/routers/reports.py`` (a module auto-discovered by ``app.routers``). It
deliberately has no ``router`` attribute and no ``routers`` subpackage, so adding ``app.reports`` to the
extension list later can never mount the endpoints twice. Definitions of every number: README.md.
"""
