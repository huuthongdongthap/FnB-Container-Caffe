# Plan: Dashboard Redesign (MD3 + Zen Design OS V2.1 + Design DNA) — Screen 4 of "all"

## Context
- Branch base: `fix/orders-redesign-md3-issue212` (PR #4 open for Orders, targeting main)
- POS (#308 upstream MERGED), KDS (#3 open), Orders (#4 open)
- Stitch project `projects/9964303502792214618` created (FOUNDER_AUTHORIZED)
- Dashboard Stitch artifact generated: `fnb-container-caffe — Exception-First Operational Control Plane (A01)`, screen `3774cf35c2714218bc46b6ba6cadb6d6`, design system `assets/63c626d2a4b34b8b8fa0a2076ae163ee`
- No `DESIGN.md` exists for `stitch-exports/dashboard/` — artifact is the Stitch-generated screen above

## Done means
- Dashboard page (`src/pages/admin/Dashboard.tsx`) migrated to Design DNA tokens (deep navy #00142c, primary #b8c7e2, chrome #c6c6c7, bronze #efbd8a)
- No off-palette hexes in Dashboard surface
- Every async Dashboard action shows idle/loading/success/error states adjacent to the button, role="alert" errors inline (no silent dead buttons)
- `ROUTE_SCREEN_MAP.json` validates PASS v2.1 for POS + KDS + Orders + Dashboard entries
- `npm run build` → 0 errors; `npm test` → all Dashboard tests pass; isolated review clean
- No console.log, no :any, no fake data/metrics

## Non-goals
- No BE logic changes
- No production deploy
- No redesign of screens without approved Stitch artifact (TableManagement, ManageMenu, Inventory deferred until Stitch artifacts exist — they now do, so they're next in queue)

## Constraints
- Zen Design OS V2.1 L0–L5; MD3; no cross-project font/token leakage
- Build 0 errors, tests all pass
- One screen per PR
