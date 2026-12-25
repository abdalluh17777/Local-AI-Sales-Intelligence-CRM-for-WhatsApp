# Contributing

Thanks for helping. For anything larger than a small fix, open an issue first so we can agree on the approach.

## Set up

Follow the quick start in the [README](README.md#quick-start). For development, `scripts\dev.ps1 -Run` opens the API, the
gateway (fake WhatsApp driver) and the web app with auto-reload, using the tools installed by `scripts\setup.ps1`.

## Before opening a pull request

1. Add or update tests. A bug fix starts with a test that fails without it.
2. Run the checks for the part you changed:

   | Part | Commands |
   |---|---|
   | `api/` | `uv run pytest -q`, `uv run ruff check .`, `uv run ruff format --check .` |
   | `gateway/` | `npm test`, `npm run typecheck` |
   | `web/` | `npm run typecheck`, `npm run lint`, `npm run test:e2e` |

3. If you changed an API route or schema, refresh the contract: `uv run python -m app.cli export-openapi` in `api/`, then
   `npm run gen:api` in `web/`.
4. If you changed a database model, add an Alembic migration.

## Conventions

- Interface text is Modern Standard Arabic and lives in the `i18n` files. Code, comments and commit messages are in English.
- Business rules belong in the API. The gateway only translates between HTTP and WhatsApp.
- Behaviour described in [docs/SPEC.md](docs/SPEC.md) changes together with that document.
- **Never commit real data.** Use invented names, `.example` domains and made-up numbers in tests, fixtures and screenshots.
