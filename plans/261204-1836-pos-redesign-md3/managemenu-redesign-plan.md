# Plan: ManageMenu Redesign (MD3 + Zen Design OS V2.1 + Design DNA) — Screen 7 of "all"

## Context
- Branch base: `fix/tablemanagement-redesign-md3-issue212` (PR #7 open for TableManagement, targeting main)
- POS (#308 upstream MERGED), KDS (#3 open), Orders (#4 open), Dashboard (#5 open), Inventory (#6 open), TableManagement (#7 open)
- ManageMenu Stitch artifact generated: `fnb-container-caffe — Menu Management Control Plane (A01)` on Stitch project `projects/9964303502792214618`, design system `assets/63c626d2a4b34b8b8fa0a2076ae163ee`
- ManageMenu page: `src/pages/admin/ManageMenu.tsx` + ~12 sub-components (tab-bar, product-list, category-list, product-modal, category-modal, confirm-delete-modal, modifier-link-editor, modifier-group-list, modifier-group-modal, modifier-choice-modal, happy-hour-section, menu-api)
- Hardcoded semantic colors present: rose/red error alerts, emerald/zinc badges, muted text

## Done means
- ManageMenu page + sub-components migrated to Design DNA tokens (deep navy #00142c, primary #b8c7e2, chrome #c6c6c7, bronze #efbd8a)
- No off-palette hexes / semantic Tailwind color hardcodes in ManageMenu surface
- Every async ManageMenu action (create/edit/delete product/category/modifier/happy-hour, toggle availability) shows idle/loading/success/error states adjacent to the button, role="alert" errors inline (no silent dead buttons)
- `ROUTE_SCREEN_MAP.json` validates PASS v2.1 for POS + KDS + Orders + Dashboard + Inventory + TableManagement + ManageMenu entries
- `npm run build` → 0 errors; `npm test` → all ManageMenu tests pass; isolated review clean
- No console.log, no :any, no fake data/metrics

## Non-goals
- No BE logic changes
- No production deploy

## Constraints
- Zen Design OS V2.1 L0–L5; MD3; no cross-project font/token leakage
- Build 0 errors, tests all pass
- One screen per PR
