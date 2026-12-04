# Plan: KDS Redesign (MD3 + Zen Design OS V2.1 + Design DNA) — Screen 2 of "all"

## Context
- Branch: `fix/wave4-fe-be-rbac-missing-apis`
- POS redesign complete (f9ebf9d3), PR #308 open (MERGEABLE, needs maintainer merge)
- KDS is screen #2 per kongming sequencing: critical ops partner of POS, approved Stitch artifact exists at `stitch-exports/kds/`, `StitchKDSNew` already wired in `src/pages/KDS.tsx`
- ROUTE_SCREEN_MAP.json updated with KDS entry (archetype A01, D3_DENSE density), validated PASS v2.1

## Done means
- KDS components use Design DNA tokens from DESIGN.md (deep navy #00142c, primary #b8c7e2, chrome #c6c6c7, bronze #efbd8a, Space Grotesk/Libre Caslon) — no off-palette hexes (#010f1f, #051424, #273647, #39475e, #E2E8F0, #34d399, #ef4444, #2c1700)
- Every async KDS action (start prep / complete / pickup / recall) shows loading state (idle/loading/success/error) adjacent to the button, role="alert" errors inline
- `ROUTE_SCREEN_MAP.json` validates PASS v2.1 for both POS and KDS entries (already done)
- `npm run build` → 0 errors; `npm test` → all KDS tests pass; isolated review clean
- No console.log, no :any, no fake data/metrics

## Non-goals
- No BE logic changes
- No production deploy
- No redesign of screens without approved Stitch artifact (TableManagement, ManageMenu, Inventory deferred)

## Constraints
- Zen Design OS V2.1 L0–L5; MD3; no cross-project font/token leakage
- Build 0 errors, tests all pass
