# Plan: TableManagement Redesign (MD3 + Zen Design OS V2.1 + Design DNA) — Screen 6 of "all"

## Context
- Branch base: `fix/inventory-redesign-md3-issue212` (PR #6 open for Inventory, targeting main)
- POS (#308 upstream MERGED), KDS (#3 open), Orders (#4 open), Dashboard (#5 open), Inventory (#6 open)
- TableManagement Stitch artifact generated: `fnb-container-caffe — Table Management Control Plane (A01)` on Stitch project `projects/9964303502792214618`, design system `assets/63c626d2a4b34b8b8fa0a2076ae163ee`
- TableManagement page: `src/pages/admin/TableManagement.tsx` + TableManagement-card.tsx, TableManagement-filters.tsx, table-transfer-dialog.tsx, TableManagement-constants.ts
- Hardcoded semantic colors present: emerald/amber/sky/red/indigo status dots & badges, bulk action buttons, zone headers, loading states

## Done means
- TableManagement page + sub-components migrated to Design DNA tokens (deep navy #00142c, primary #b8c7e2, chrome #c6c6c7, bronze #efbd8a)
- No off-palette hexes / semantic Tailwind color hardcodes in TableManagement surface
- Every async TableManagement action (set status, bulk set status, release table, transfer table) shows idle/loading/success/error states adjacent to the button, role="alert" errors inline (no silent dead buttons)
- `ROUTE_SCREEN_MAP.json` validates PASS v2.1 for POS + KDS + Orders + Dashboard + Inventory + TableManagement entries
- `npm run build` → 0 errors; `npm test` → all TableManagement tests pass; isolated review clean
- No console.log, no :any, no fake data/metrics

## Non-goals
- No BE logic changes
- No production deploy
- No redesign of screens without approved Stitch artifact (ManageMenu deferred until Stitch artifact generated — it now exists, so it's next)

## Constraints
- Zen Design OS V2.1 L0–L5; MD3; no cross-project font/token leakage
- Build 0 errors, tests all pass
- One screen per PR
