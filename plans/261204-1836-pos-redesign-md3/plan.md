# Plan: Redesign FE POS flow (MD3 + Zen Design OS V2.1) — Issue #212 follow-up

## Context
- Branch: `fix/wave4-fe-be-rbac-missing-apis`
- Issue #212 (BE) already verified zero bug: validators + OpenAPI handler block fake customer data on delivery orders; 41 BE tests pass.
- Scope: redesign FE POS flow (`src/pages/admin/POS.tsx` + `src/components/stitch/StitchPOSNew-menu-section.tsx`) per MD3 + Zen Design OS V2.1 + Design DNA `DESIGN.md` (AURA CAFE: dark navy #00142c, chrome #c6c6c7, bronze #efbd8a, Space Grotesk/Libre Caslon, glassmorphism, bronze CTAs).
- Create `ROUTE_SCREEN_MAP.json` (density D3_DENSE, archetype admin_control_plane) for Gate 1 structural authority.

## Done means
- BE verification re-run: order/delivery/COD/POS tests → 0 failures.
- FE: POS flow redesigned per Design DNA tokens; every async button shows idle/loading/success/error (role="alert") states adjacent to control; no fake data/metrics; no console.log in production code.
- `ROUTE_SCREEN_MAP.json` created; `design-system/pages/admin-pos.md` created (page-specific tokens override MASTER.md).
- `npm run build` → 0 errors; `npm test` → all pass; isolated `ak-code-review` clean.

## Non-goals
- No BE logic changes (already fixed; only verify).
- No redesign of screens outside POS flow.
- No production deploy.

## Constraints
- Zen Design OS V2.1 (L0–L5); MD3; no font/token/color migration across projects.
- No `:any`, no console.log, no fake data.
- Build 0 errors, tests all pass.
