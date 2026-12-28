# Release checklist — Dokploy V2 UI parity

Verdict: **NO-GO** (first slice only; most routes unchecked, no visual or
packaged-binary evidence yet). Do not publish a release from this branch
until every P0 gate below passes.

| Gate | State |
|---|---|
| Frontend typecheck (`cd web && bun run typecheck`) | Pass (this slice) |
| Frontend build (`cd web && bun run build`, Bun lockfile) | Pass (this slice); pre-existing chunk-size warning |
| Rust format (`cargo fmt --check`) | Not run this slice |
| Rust tests (`cargo test --locked`) | Not run this slice |
| Rust clippy (repo policy) | Not run this slice |
| Packaged binary smoke (frontend built first, then release binary) | Not run — placeholder/stale `web/dist` embed check (V2-08) pending |
| Disposable DB E2E (setup → login → create project → detail → create service) | Not run — Docker + PostgreSQL smoke pending |
| Visual parity screenshots (dark/light, 1440x900, 390x844, …) | Not captured; no route is visual PASS |
| Route matrix complete | 63 SPA routes inventoried in `route-matrix.md`; only shell/Projects/Search touched |
| License/NOTICE | Dokploy v0.32.0 Apache-2.0 adaptations documented in `reference-map.md`; no proprietary code copied; OpenDeploy `LICENSE`/`NOTICE` unchanged |
| Version bump / GitHub release | Not done (owner approval required) |
| Source commit | Branch `fix/dokploy-v2-ui-parity` from `966ec5f`; nested `dokploy/` gitlink pulled to `origin/main` `f86494237` (uncommitted gitlink change) |

## Remaining work before GO

1. Disposable-environment smoke of the Rust-served app (port 3000) and
   screenshots for shell + Projects + create dialog + project detail.
2. Route-by-route pass in P0 order (auth, project detail/environments,
   deploy wizard, application/compose/database services, search, jobs).
3. Unified typed API client audit (V2-04) and Home aggregation fix (V2-06).
4. Dialog size variants / sticky footers for long forms (V2-07).
5. Full gates: `cargo fmt --check`, `cargo test --locked`, clippy per repo
   policy, existing CI, packaged smoke, install/upgrade/rollback on a clean
   disposable VM.
