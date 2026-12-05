# Plan: Inventory Redesign (MD3 + Zen Design OS V2.1 + Design DNA) — Screen 5 of "all"

## Context
- Branch base: `fix/dashboard-redesign-md3-issue212` (PR #5 open for Dashboard, targeting main)
- POS (#308 upstream MERGED), KDS (#3 open), Orders (#4 open), Dashboard (#5 open)
- Inventory Stitch artifact generated: `fnb-container-caffe — Inventory Management Control Plane (A01)` on Stitch project `projects/9964303502792214618`, design system `assets/63c626d2a4b34b8b8fa0a2076ae163ee`
- Inventory page: `src/pages/admin/Inventory.tsx` + 6 sub-components (stats-cards, ingredients-tab, movements-tab, suppliers-tab, forecast-tab, movement-modal)
- Hardcoded semantic colors present: rose/amber/emerald/sky/violet badges, error alerts, status badges

## Done means
- Inventory page + sub-components migrated to Design DNA tokens (deep navy #00142c, primary #b8c7e2, chrome #c6c6c7, bronze #efbd8a)
- No off-palette hexes / semantic Tailwind color hardcodes in Inventory surface
- Every async Inventory action (record stock movement) shows idle/loading/success/error states adjacent to the button, role="alert" errors inline (no silent dead buttons)
- `ROUTE_SCREEN_MAP.json` validates PASS v2.1 for POS + KDS + Orders + Dashboard + Inventory entries
- `npm run build` → 0 errors; `npm test` → all Inventory tests pass; isolated review clean
- No console.log, no :any, no fake data/metrics

## Non-goals
- No BE logic changes
- No production deploy
- No redesign of screens without approved Stitch artifact (TableManagement, ManageMenu deferred until Stitch artifacts generated — they now exist, so they're next)

## Constraints
- Zen Design OS V2.1 L0–L5; MD3; no cross-project font/token leakage
- Build 0 errors, tests all pass
- One screen per PR
