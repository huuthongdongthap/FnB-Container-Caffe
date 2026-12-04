# Plan: Orders Redesign (MD3 + Zen Design OS V2.1 + Design DNA) — Screen 3 of "all"

## Context
- Branch base: `fix/kds-redesign-md3-issue212` (PR #3 open for KDS, targeting main)
- POS redesign complete (f9ebf9d3), KDS redesign complete (PR #3)
- Orders is screen #3 per kongming sequencing: KDS → Orders → Dashboard → ...
- Approved Stitch artifact exists at `stitch-exports/admin-orders/` (`stitch_fnb_container_caffe_admin_orders_20261121`)
- Orders page `src/pages/admin/Orders.tsx` already wires `StitchOrderMgmtNew` (lossless binding preserved)
- `StitchOrderMgmtNew*` components currently use old `--aura-*` palette from aura-tokens.css, NOT canonical DESIGN.md tokens (#00142c deep navy, #b8c7e2 primary, #c6c6c7 chrome, #efbd8a bronze)
- Hardcoded hexes remain: table.tsx:124 `bg-[#0A1A2E]`, Orders.tsx modals `bg-[#0A1A2E]`, `bg-[#0c1c30]`, `bg-amber-400`, `text-[#0c1c30]`, `text-amber-400` variants, status-badge/channel-badge amber/emerald/slate/sky/red/rose tones

## Done means
- Orders stitch components migrated to Design DNA tokens (deep navy #00142c, primary #b8c7e2, chrome #c6c6c7, bronze #efbd8a) via new `stitch-order-mgmt-styles.ts`
- No off-palette hexes (#0A1A2E, #0c1c30, #e8e8e8, #a0a8b0, #0c1c30, #343536, amber/emerald/slate/sky/red/rose hardcodes) in Orders stitch surface
- Every async Orders action (mark COD paid, assign shipper, mark delivery failed, cancel, status transition, PayOS QR, refund) shows idle/loading/success/error states adjacent to the button, role="alert" errors inline (no silent dead buttons)
- `ROUTE_SCREEN_MAP.json` validates PASS v2.1 for POS + KDS + Orders entries
- `npm run build` → 0 errors; `npm test` → all Orders tests pass; isolated review clean
- No console.log, no :any, no fake data/metrics

## Non-goals
- No BE logic changes
- No production deploy
- No redesign of screens without approved Stitch artifact (Dashboard, TableManagement, ManageMenu, Inventory deferred)

## Constraints
- Zen Design OS V2.1 L0–L5; MD3; no cross-project font/token leakage
- Build 0 errors, tests all pass
- One screen per PR
