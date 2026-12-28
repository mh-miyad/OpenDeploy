# Reference map — Dokploy v0.32.0 → OpenDeploy

Reference checkout: Dokploy `v0.32.0` =
`4a224a1488a4a232308286ceb97b4122e189e2c1`, read-only outside the product
tree (`C:\Users\walton\AppData\Local\Temp\opencode\dokploy-v0.32.0`).
The nested `dokploy/` gitlink in this repo was pulled to `origin/main`
`f86494237` for reference only; UI work is pinned to v0.32.0 above.

License: Dokploy `LICENSE.MD` is Apache-2.0 for everything outside
`/proprietary` directories (`LICENSE_PROPRIETARY.md` applies inside them).
No proprietary files were copied. Adaptations below follow upstream
structure/classes with OpenDeploy's Rust API; OpenDeploy's own
`LICENSE`/`NOTICE` are unchanged.

| Upstream file (v0.32.0) | OpenDeploy file | Adaptations | License |
|---|---|---|---|
| `apps/dokploy/src/components/layouts/header.tsx` | `web/src/components/layout/AppShell.tsx` | Top bar now: logo, `/` divider, org dropdown, Projects/Infrastructure/Settings tabs, search button, account menu, mobile menu. Dropped upstream org create/edit/delete dialogs, whitelabeling, PostHog, Better Auth and the update button (OpenDeploy equivalents are the organizations settings page, the Rust `/api/me` session, and no real update check). Old sidebar-only links (workspace tools, settings subroutes, per-server tools) moved to a contextual sub-nav row and the mobile menu so nothing became unreachable. Old header clock and unconditional "Update Available" button removed. | Apache-2.0 |
| `apps/dokploy/src/routes/_app/route.tsx` | `web/src/components/layout/AppShell.tsx` (`main` wrapper) | Same `flex min-h-screen flex-col` shell; demo/cloud/impersonation banners omitted (OpenDeploy is self-hosted, single binary). | Apache-2.0 |
| `apps/dokploy/src/styles.css` (theme tokens, `:root` dark + `html.light`, `app-label` utility, container scale) | `web/src/index.css` | Token values ported (hex, dark card `#0a0a0a`, border `#1f1f1f`, input `#262626`, ring `#525252`, …). Kept OpenDeploy's `.dark` class contract from the existing theme toggle instead of upstream's `html.light`; `--color-*` now reference the hex vars directly instead of `hsl(var(--…))`, and the two inline `hsl(var(--muted))` styles in `Login.tsx`/`Setup.tsx` were updated to `var(--muted)`. `app-label` utility ported. | Apache-2.0 |
| `apps/dokploy/src/routes/_app/projects.tsx` (`validateSearch` `q`) | `web/src/main.tsx` (`projectsRoute`), `web/src/pages/Projects.tsx` | Projects search is now URL state (`?q=`), survives reload/back-forward. Same pattern applied to `/search`. | Apache-2.0 |
| `apps/dokploy/src/components/dashboard/projects/projects-home.tsx` (1400px container, dashed guides, "Workspace / Your projects" heading, import/create actions, pagination) | `web/src/pages/Projects.tsx` | Container is `PageFrame` (now a flat centered 1400px container instead of the old floating boxed card). Import button links to OpenDeploy's real `/templates/import` route. Grid/list toggle and 16-per-page pagination ported. `PageFrame` itself changed for every page: no sidebar-colored outer box/shadow. | Apache-2.0 |
| `…/projects/projects-stats.tsx` (bordered metric strip) | `web/src/pages/Projects.tsx` (`Stat`) | Strip classes ported; labels changed to what `/api/projects` actually returns (Projects / Services / Environments / Newest with real counts). Upstream Deploying/Failed/Servers cells need per-service statuses and server list that the projects endpoint does not return, so they were not faked. | Apache-2.0 |
| `…/projects/projects-toolbar.tsx` (search field, filter chips, grid/list toggle) | `web/src/pages/Projects.tsx` | Search/chip/view-toggle classes ported. Chips are All / With services / Empty derived from real service counts (upstream All/Deploying/Failing need service statuses). Existing tag filter and sort selects retained, restyled to the same height. | Apache-2.0 |
| `…/projects/project-card.tsx` (initials tile, name link, chips, dashed footer) | `web/src/pages/Projects.tsx` (card) | Card classes ported. Service-name chips replaced with application/database/compose count chips because `/api/projects` returns counts only. The old non-functional `⋯` span was removed rather than kept as a fake menu; upstream's actions menu (rename/delete) has no OpenDeploy project-card equivalent yet. | Apache-2.0 |
| `…/projects/recent-deployments.tsx` (deployments table) | `web/src/pages/Projects.tsx` (Recent deployments) | Table classes ported; data from OpenDeploy's real `/api/jobs?limit=5` (title, project, status, duration, started). Rows link to `/jobs/$id`; "View all" links to `/jobs`. | Apache-2.0 |
| `…/projects/handle-project.tsx` (create dialog) | `web/src/pages/Projects.tsx` (dialog) | Title/description text ported. No react-hook-form/zod/tRPC: the dialog keeps OpenDeploy's urlencoded `POST /projects` to the Rust handler, then verifies persistence by refetching `/api/projects` and finding the created project before showing success or navigating (fixes the old redirect-URL-only success path, V2-03). | Apache-2.0 |
