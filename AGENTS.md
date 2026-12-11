# AGENTS.md

Message Gateway — lightweight, modular personal notification aggregation & smart forwarding platform (`Bun >=1.4`, `TypeScript 6.0`, `Hono 5`, `Zod 4`, `React 19`, `Vite 8`, `Tailwind CSS 4`, `bun:sqlite`).

## Canonical Commands

- Install / Sync: `bun install --frozen-lockfile`
- Activate Hooks (fresh clone): `bun run hooks:install`
- Dev (HMR): `bun run dev` (`--only <mail-collector|webhook-hub|chat-gateway>`); each console keeps its `start` port (`:3100` / `:3001` / `:3200`) served by Vite, with `/api` and `/internal` proxied to a hidden `bun --watch` backend (chat-gateway runs `--local` with auto-provisioned secrets).
- Foreground Start (built UI): `bun run start` (`--only <mail-collector|webhook-hub|chat-gateway>`)
- Daemon Lifecycle: `bun run start -- --daemon`, `bun run status`, `bun run stop`, `bun run restart -- --daemon`
- Targeted Tests: `bun test <path/to/file.test.ts>`
- Auto-Format: `bun run format`
- **Unified Quality Gate**: `bun run quality` (supports `--stage <topology-version|format|typecheck|lint-lsp|test|build>` and `--verbose`)

## Repository Topology & Hard Invariants

- **Root Markdown Policy**: Keep ONLY `README.md` and `AGENTS.md` at the repository root. Place all architecture, plan, quality, ADR, and task docs under `docs/` (`docs/plan.md`, `docs/architecture.md`, `docs/quality.md`, `docs/adr/`, `docs/tasks/`). Never create hidden planning directories.
- **Unified `out/` Artifact Root**: Route ALL build outputs (`out/dist/`), binaries (`out/bin/`), coverage (`out/coverage/`), daemon PIDs (`out/run/`), and daemon logs (`out/logs/`) strictly under `out/`. Never emit `dist/`, `build/`, `target/`, `bin/`, or `coverage/` at root or inside `apps/*` / `packages/*`.
- **Root-Only Lifecycle**: Manage all subproject startup/shutdown, builds, and quality checks exclusively via root `package.json` and `scripts/ctl.mjs` (zero foreign scripting runtimes; no per-subdirectory `.sh`/`.ps1`/`.bat` scripts).
- **Service Isolation**: `apps/mail-collector`, `apps/webhook-hub`, and `apps/chat-gateway` MUST NOT import each other directly (enforced by ESLint `no-restricted-imports`); share contracts strictly via `@mg/shared`. Keep `webhook-hub` public ingress (`:3000`) physically isolated from its admin/internal port (`:3001`).
- **Version SSOT**: Root `package.json` `"version"` is the single source of truth; all workspace `package.json` manifests and `RELEASE_TAG` parity are enforced by `bun run quality`.

## Code Retrieval (XERJ)

- XERJ prefix: `"mg"`
- **Module Navigation**: Before reading source files across a feature, check the `Core File Map` in `docs/architecture.md` to jump directly to the owning file; keep the map updated when adding core modules or splitting large files.
- **Cohesive File Boundaries & Targeted Reading**: Keep files cohesive (~200–500 lines; split >600-line files on clear sub-responsibilities, avoid 20–60 line micro-fragmentation). For >500-line files, locate symbols via bare `read` skeleton or `xerj_def`/`grep`, then read only needed line ranges.

## Coding & Completion Gate

- Write behavioral tests at public interfaces/seams for every new capability or bug fix.
- During iteration, run narrow checks appropriate to the change (target package tests or `bun run quality -- --stage <name>`) instead of repeating the full Quality Gate after every edit.
- Run `bun run quality` **once** on the final tree before handoff (or let the `pre-commit` hook enforce it once during commit; see [`docs/quality.md`](docs/quality.md) for full capability matrix, diagnostic limits, and debt policy), re-sync XERJ (`xerj autoindex . --prefix mg --no-graph --code-analyzer code --yes`), and execute `post-impl` convergence.
- Never suppress errors/linters (`@ts-ignore`, `any`, `eslint-disable`), delete tests, or use `--no-verify`.
