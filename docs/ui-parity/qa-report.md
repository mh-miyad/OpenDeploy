# QA report — Dokploy V2 UI parity (living document)

Branch: `fix/dokploy-v2-ui-parity` (from `966ec5f`).
Reference: Dokploy v0.32.0 `4a224a1488a4a232308286ceb97b4122e189e2c1`.

## Defects from the master prompt

| ID | Status | What changed | Evidence |
|---|---|---|---|
| V2-01 shell | Fixed in code, visual NOT TESTED | `AppShell.tsx` rewritten from the 19.5rem floating/collapsible sidebar to the v0.32.0-style top header (logo, org switcher, Projects/Infrastructure/Settings tabs, search, account menu). OpenDeploy-only tools preserved in a contextual sub-nav (workspace/settings/per-server) and the mobile menu. Header clock removed. | `bun run typecheck` pass, `bun run build` pass. Screenshots pending. |
| V2-02 tokens | Fixed in code, visual NOT TESTED | `index.css` HSL token sets replaced with the pinned reference hex tokens (dark + light), `app-label` utility and container scale ported; inline `hsl(var(--muted))` in `Login.tsx`/`Setup.tsx` fixed to `var(--muted)`. | Build pass. Computed-style/screenshot check pending. |
| V2-03 create project | Fixed in code, HTTP/visual E2E pending | `web/vite.config.ts`: `/projects` (and other legacy form prefixes) now proxy non-GET requests to Axum while GETs keep serving the Vite SPA. `Projects.tsx` no longer trusts a 200/redirect: it refetches `/api/projects` and only navigates/succeeds when the created project is found there. | Typecheck/build pass. Disposable-DB HTTP smoke still to run. |
| V2-04 unified client | Partial | Dev proxy coverage added for the main form prefixes, but `lib/api.ts` still mixes JSON POST and raw urlencoded responses per page. Full mutation audit remains. | — |
| V2-05 routing | Fixed | Typed `validateSearch` added for `/projects` (`q`) and `/search` (`q`); `Search.tsx` no longer casts through `any`. Unused `react-router` dependency removed (no non-TanStack imports existed in `web/src`); `bun.lock` updated (1 package removed). | Typecheck/build pass. |
| V2-06 fake status / N+1 | Partial | The unconditional "Update Available" sidebar button was removed with the shell rewrite (no real update check exists in `/api/me`). Home page per-project detail queries (N+1) not yet reworked. | — |
| V2-07 dialogs | Not changed this slice | Existing dialog already caps height (`max-h-[90vh]`), scrolls, and guards nested popups. Reference size variants and sticky-footer long-form layout still pending. | — |
| V2-08 release binary | Not tested this slice | Frontend builds to `web/dist`; Rust binary smoke (placeholder/stale embed check) still to run. | `bun run build` pass only. |
| V2-09 honest states | Partial | Projects page now has real loading skeletons, an error state with retry, and distinct empty/no-match states. Unsupported enterprise paths across other pages not yet audited. | — |

## New findings this slice

- `web/public/opendeploy.svg` does not exist; the logo is served by the Rust
  binary route `/opendeploy.svg` (`src/main.rs`). It 404s under Vite dev but
  works in the released binary — unchanged from before.
- Old sidebar duplicated "Settings" and "Profile" (both `/settings/profile`);
  the duplicate was dropped in the new sub-nav.
- Project card had a non-functional `⋯` span; removed instead of faking a menu.
- `/api/projects` returns counts only (no per-service names/statuses), so the
  reference stats strip and service-name chips were adapted to real aggregates.

## Visual / E2E evidence

None captured yet. No route is marked visual PASS. Next step is the
disposable Postgres + Rust binary smoke (port 3000) with screenshots at
1440x900 / 390x844 in dark and light for the shell, Projects, create-project
dialog and project detail.

## Test commands run this slice

- `cd web && bun install` — lockfile updated, 1 package removed.
- `cd web && bun run typecheck` (`tsc --noEmit`) — pass.
- `cd web && bun run build` — pass (pre-existing Rollup annotation and
  chunk-size warnings only).
