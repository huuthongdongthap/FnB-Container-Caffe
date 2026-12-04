# Unified Execution Plan — Issues `#212`–`#240` (`fix/issues-212-240-unified`)

- **Status**: In Progress (Gate 3 Autonomous Execution)
- **Base**: `origin/main` @ `a2f98bcd`
- **Target**: Single unified PR from `minhlongs:fix/issues-212-240-unified` to `huuthongdongthap/FnB-Container-Caffe:main`
- **Triage Evidence**: `plans/reports/triage-261125-all-29-issues-212-240.md`

## Phases & File Ownership

1. **Phase 0 — Canonical Schema, Migration `20261125_01` & Shared Role Primitives (Orchestrator)**
   - Files: `worker/db/migrations/20261125_01_unified_kds_shifts_inventory_saas_schema.sql` (+ `.down.sql`), `worker/schema.sql`, `db/schema.sql`, `worker/src/lib/staff-session.ts`, `worker/src/schemas/common.ts`, `worker/src/__tests__/integrations/loyalty-referrals-inventory-po-cutover.test.ts`, `worker/src/__tests__/routes/web-payment-and-staging-gates.test.ts`, `tests/bootstrap-payment-schema.test.ts`.
   - Verification: `npx vitest run tests/bootstrap-payment-schema.test.ts worker/src/__tests__/integrations/loyalty-referrals-inventory-po-cutover.test.ts worker/src/__tests__/routes/web-payment-and-staging-gates.test.ts`.

2. **Batch 1 — Parallel Subagent Worktrees (`W1`, `W2`, `W5`)**
   - **W1 (`#213, #216, #219, #220, #221, #235`)**: KDS UI/Priority/i18n, KDS backend/stream/mobile, Station Tickets, OrderBroadcaster DO fan-out, Order/KDS hold & display parity.
   - **W2 (`#222, #223, #234, #237`)**: Shifts multi-tenant & overnight schedules, Cash Reconciliation & atomic handover, Walk-in Check-in, Table Sessions, Mobile Tables, Reservations, Cal.com ICT, Admin QR & Table CRUD.
   - **W5 (`#214, #215, #217, #218, #233, #238`)**: Customer Navigation & Discovery, Phone OTP & Email Registration, Cashback Wallet UI/API, `/loyalty` & `/account` shell deduplication, Public Storefront/Contact/Events/Reviews, Admin Loyalty/Birthday/Dynamic Pricing.

3. **Batch 2 — Parallel Subagent Worktrees (`W3`, `W4`, `W6`) on Top of Integrated Batch 1**
   - **W3 (`#212, #224, #225, #226`)**: POS Delivery validation & `pay_now`/`cash_tendered`, COD cancel/refund/split & shift custody, PayOS late settlement & `expireUnpaidOnlineOrders` full rollback, Delivery/Shipper state machine & BOM spoilage.
   - **W4 (`#228, #229, #230, #231`)**: Inventory/Forecasting/Snapshots & multi-tenant Crons, ManageMenu & Happy Hour ICT/Admin UI, DinDin BOM/PayOS/Print & ERPNext sync, Daily Reconciliation/Sales CSV/Payout/P&L/Reports net-refund accounting.
   - **W6 (`#227, #232, #236, #239, #240`)**: SaaS Self-Serve Onboarding/Billing/Devices/VerifyEmail, Referrals/Chat/ZNS/WELCOME/Mixpost, WebPush/Notification Settings, Admin Audit Logs/Recruitment/MRR multi-tenant, AI Concierge/Recommendations/Signage/Telemetry/Pretix/Zalo OA.

4. **Phase 3 — Full Verification, Isolated Review & PR Convergence**
   - Gates: `npm run lint`, `npm run typecheck:all`, `npm run build`, `npm run test:ci` (`set -o pipefail`), isolated `code-reviewer` **APPROVED**, single PR opened & GitHub Actions `lint-and-test` + `e2e-smoke` **PASS**.
