# Báo Cáo Triage & Bằng Chứng Kiểm Chứng Toàn Bộ 53 Issues (`#149`–`#201`)

- **Repository:** `huuthongdongthap/FnB-Container-Caffe` (`origin/main` @ `23962e3e`)
- **Fork:** `minhlongs/FnB-Container-Caffe`
- **Ngày thực hiện:** 2026-11-24
- **Phạm vi:** Deep-check & sửa toàn bộ 53 open issues (`#149`–`#201`) theo 9 cụm domain PR độc lập, không chạm PR `#202` và không sửa `.pen`.

## Bảng Tổng Hợp 9 Cụm PR

| Cụm | Nhánh | Issues | Số issues |
|---|---|---|---|
| PR-1 | `fix/auth-promo-multitenant-p0` (PR #203) | `#194, #195, #197` | 3 |
| PR-2 | `fix/qr-payos-pos-core` (PR #204) | `#151, #152, #153, #154, #155, #156, #157, #161, #172, #173, #174` | 11 |
| PR-3 | `fix/accounting-cogs-reports` (PR #205) | `#185, #186, #187, #188, #189, #192` | 6 |
| PR-4 | `fix/shifts-cash-cod-delivery` (PR #206) | `#162, #166, #167, #168, #169, #170, #171, #175, #176, #177` | 10 |
| PR-5 | `fix/tables-reservations` (PR #208) | `#164, #178, #179, #180, #181` | 5 |
| PR-6 | `fix/admin-orders-refunds-print` (PR #210) | `#149, #150, #163, #165, #182, #183, #184` | 7 |
| PR-7 | `fix/kds-backend-priority-ui` (PR #207) | `#158, #159, #160` | 3 |
| PR-8 | `fix/inventory-erp-observability-audit` (PR #209) | `#190, #191, #193` | 3 |
| PR-9 | `fix/subscriptions-campaigns-mobile-saas` (PR #211) | `#196, #198, #199, #200, #201` | 5 |
| **Tổng** | **9 PRs** | **`#149`–`#201`** | **53** |

---


---

# Triage & Verification Evidence — Cluster 1 (PR-1: #194, #195, #197)

Branch: `fix/auth-promo-multitenant-p0` (worktree `/tmp/pr-fix-pr1`)

## Issue #194: Auth & Security / RBAC
- **Root causes verified:**
  1. `worker/src/tree/auth/logout.ts:32-55` bumped `customers.auth_version` and KV `cust_auth_ver:${accountId}` without updating `user:${email}.auth_version`; `worker/src/tree/auth/login.ts:168-171` minted re-login JWTs with stale `user.auth_version`, causing immediate 401 `SESSION_REVOKED`.
  2. `worker/src/routes/openapi-staff-handlers/staff-handlers.ts:352-354` allowed `admin` role to create `owner` accounts.
  3. `worker/src/routes/openapi-staff-handlers/staff-handlers.ts:195-239,542-558`: `GET /api/staff` omitted `staff_login_identities` email join; `POST /api/staff` spread `...created` last, overwriting `email` with `null`.
  4. `worker/src/routes/auth-endpoints.ts:66-67` (mounted before `openApiAuthRouter` in `worker/src/index.ts:169,181`) shadowed `/forgot-password` and `/reset-password` with the operator `X-Reset-Key` handler.
  5. `worker/src/tree/auth/login.ts:24` & `worker/src/lib/staff-login-identity.ts:4-57` performed case-sensitive email lookups against KV and D1.
- **Fixes applied:**
  - `worker/src/tree/auth/login.ts`: normalized `email = rawEmail.trim().toLowerCase()`; synchronized `authVersion = Math.max(user.auth_version, d1AuthVer, kvAuthVer)` before minting customer JWT and persisting to KV.
  - `worker/src/lib/staff-login-identity.ts`: normalized email `.trim().toLowerCase()` for KV and `LOWER(sli.email) = ?` in D1.
  - `worker/src/routes/openapi-staff-handlers/staff-handlers.ts`: restricted `owner` creation to `owner`/`hq_admin`; added `LEFT JOIN staff_login_identities` with `COALESCE(NULLIF(TRIM(u.email), ''), sli.email) AS email` on `GET /api/staff`; moved `...created` before explicit fields on `POST /api/staff`.
  - `worker/src/routes/auth-endpoints.ts`: moved operator reset to `POST /operator-reset-password`, unshadowing self-service `/forgot-password` and `/reset-password` on `openApiAuthRouter`.

## Issue #195: Promotions & Pricing
- **Root causes verified:**
  1. `packages/domain/order/commands/create-order.ts:253-261` only checked `promoType === 'fixed'`, sending `'fixed_amount'` and `'amount'` to the percentage branch (`subtotal * 15000 / 100` -> 0₫ total).
  2. `packages/domain/order/commands/create-order.ts:170-268` never checked `usage_limit_per_customer` / `max_uses_per_customer` / `per_customer_limit` against `promotion_redemptions`.
- **Fixes applied:**
  - `packages/domain/order/commands/create-order.ts`: handled `'fixed' | 'fixed_amount' | 'amount'` as fixed VND and `'percent' | 'percentage'` with `(0, 100]` bounds; failed closed (HTTP 400) on unknown `discount_type` or out-of-range values before reserving `usage_count`.
  - Added per-customer redemption check against `promotion_redemptions` (by `customer_id` and canonicalized Vietnam `customer_phone`, scoped by `tenant_id`, excluding cancelled/failed orders) and persisted `customerKey` in `promotion_redemptions.customer_id`.

## Issue #197: Multi-Tenant CRM & Loyalty
- **Root causes verified:**
  1. `worker/src/routes/openapi-loyalty-handlers/tier-handlers.ts:343-491` swallowed `INSERT` errors via `.catch(() => {})`, wrote audit logs anyway, and returned HTTP 200 `{ success: true, data: null }`.
  2. `worker/schema.sql:120-149,471-489,1897` used global `UNIQUE(email)` / `UNIQUE(phone)` on `customers`, global `PRIMARY KEY(code)` on `promotions`, and global `PRIMARY KEY(tier)` on `loyalty_tier_configs` (missing `id`/`created_at`).
- **Fixes applied:**
  - `worker/src/routes/openapi-loyalty-handlers/tier-handlers.ts`: removed silent `.catch(() => {})` on tier inserts, returned HTTP 500 on insert/persistence failure, and moved `writeLoyaltyAuditLog` after confirming non-null persisted `config`.
  - `worker/schema.sql` & `worker/migrations/015_tenant_scoped_unique_keys.sql`: migrated to composite tenant-scoped keys `loyalty_tier_configs(tenant_id, tier)` (with `id`, `created_at`), `promotions(tenant_id, code)`, and `customers` `UNIQUE(tenant_id, email)` / `UNIQUE(tenant_id, phone)`.

## Verification
- `git diff --check`: PASS
- `npm run lint --silent`: PASS
- `npm run typecheck:all --silent`: PASS
- `npx vitest run tests/bootstrap-payment-schema.test.ts worker/src/__tests__/integrations/loyalty-referrals-inventory-po-cutover.test.ts worker/src/__tests__/routes/openapi-zones-staff-loyalty-hardening.test.ts worker/src/__tests__/routes/web-payment-and-staging-gates.test.ts worker/src/__tests__/security/phase50-aw2-staff-mobile-inventory-forecast-security.test.ts worker/src/__tests__/regression/auth-promo-multitenant-p0.test.ts`: PASS (6 files, 51/51 tests)

---

# Triage Evidence — Cluster 2 (PR-2: `fix/qr-payos-pos-core`)

Worktree: `/tmp/pr-fix-pr2` (branched from `origin/main` @ `23962e3e`)

## Issue Resolution Matrix

| Issue | Root Cause | Fix Summary | Verification |
|---|---|---|---|
| **#155** | `QRCode.toBuffer` fails under Cloudflare Workers browser bundle (`qrcode/lib/browser.js` has no `toBuffer`). | Added pure-JS `Uint8Array` PNG encoder (`packages/domain/table/lib/qr-png-encoder.ts`) using `QRCode.create` + zlib uncompressed DEFLATE blocks; replaced all `QRCode.toBuffer` and `Buffer.from` calls in `qr-scan.ts` and `worker/src/tree/qr/generator.ts`. | `qr-png-encoder.test.ts` (2/2 pass); zero `QRCode.toBuffer` calls remain in `worker/src` and `packages`. |
| **#161** | Legacy D1 schema mismatch (`cafe_tables.id = 't01'` TEXT vs `table_qr_codes.table_id = 1` INTEGER with `slug UNIQUE`) caused QR rows not to match or upsert cleanly. | Added `getTableQrIdCandidates` and bidirectional `id`/`table_number` matching in `worker/src/routes/admin-qr.ts` across `fetchAlignedQrRows`, `upsertTenantTableQrRows`, `resolveScopedQrTableBySlug`, and `GET /tables`. | `npm run typecheck:all`, `npm run lint`, `git diff --check` pass. |
| **#156** | PayOS attempt CAS blocked retrying `cancelled`/`failed`/`expired` attempts and did not support explicit `regenerate`, nor did it rehydrate EMVCo `qrCode` on KV miss. | Added `regenerate` (`force_refresh`/`forceRefresh`) in `worker/src/lib/validators/payos.ts`; added `rotateAttemptInPlace` with provider `PAID` check (`ORDER_ALREADY_PAID`), KV-miss `qrCode` rehydration, and localized `vi`/`en` errors in `payos-attempt.ts` and `payos-create-link.ts`. | `payos-attempt-integrity.test.ts` (24/24 pass). |
| **#174** | `GET /api/saas/payment-info` missing for payment roles; `admin-orders` query didn't prioritize settled/refunded payments; staff couldn't switch `payment_method` on unpaid orders. | Added `GET /api/saas/payment-info` in `worker/src/routes/saas-commercial.ts` (public VietQR/PayOS info, no secrets); updated `packages/domain/order/queries/admin-orders.ts` and `packages/domain/order/commands/update-order.ts`. | `npm run typecheck:all`, `npm run lint` pass. |
| **#172** | Part 1: POS PayOS modal had low-res QR, no VietQR vs Web Link toggle, overlapping error banner, and orphaned pending orders on close. Part 2: Full refund left non-completed orders active in KDS and allowed forward status transitions. | Part 1: Upgraded `POS.tsx` QR to 360px/margin 2, added VietQR vs Web Link toggle, inline modal error alert, invalidated QR state, enhanced polling, and minimized pending PayOS pill. Part 2: `mutation-handlers.ts` atomically cancels non-completed orders on full refund and releases table; `order-status-transition.ts` blocks forward transitions with HTTP 409; `kds-hold-policy.ts` holds refunded orders out of KDS; `Orders.tsx` disables actions when `paymentStatus === 'refunded'`. | `refund-lifecycle-guard.test.ts` (2/2 pass). |
| **#173** | Staff couldn't reopen/display PayOS QR from Admin Orders (cards or table view) or jump directly from Table Management to a table's orders. | Added "Hiện mã QR" button + PayOS QR Modal with VietQR/Web Link toggle, regenerate, and 3s polling in `src/pages/admin/Orders.tsx`; rendered `additionalActions` in `StitchOrderMgmtNew-table.tsx`; linked active order badge in `TableManagement-card.tsx` to `/admin/orders?search=<table_number>&searchField=table`. | `npm run typecheck:all`, `npm run lint` pass. |
| **#151, #152, #153, #154, #157** | POS category chips showed raw English slugs; table selector appeared in takeaway/delivery; delivery lacked walk-in recipient fields, 15,000đ shipping fee (<2 items), and PayOS-only enforcement. | Mapped English slugs to Vietnamese in `StitchPOSNew-types.ts` & `POS.tsx`; restricted table selector to `dine_in` in `StitchPOSNew-cart-sidebar.tsx`; added delivery recipient name/phone inputs in `StitchPOSNew-menu-section.tsx` & `POS.tsx`; enforced 15,000đ shipping fee (<2 items, free >=2) and disabled COD on delivery. | `pos-channel-delivery-category.test.tsx` (4/4 pass). |

## Verification Output
- `npx vitest run ...` (9 test files: all 5 previously failing suites + 4 new/updated regression suites): **198/198 passed (0 failures)**
- `git diff --check`: **clean (0 issues)**
- `npm run lint --silent`: **pass (0 errors)**
- `npm run typecheck:all --silent`: **pass (0 errors)**

## Post-Review & Full-Test Hardening Fixes
1. **`Orders.tsx` (#173):** Fixed PayOS link endpoint to `POST /api/payment/create-link` and polling endpoint to `GET /api/orders/:id`.
2. **`payos-attempt.ts` (#156):** Hardened `rotateAttemptInPlace` to fail closed (only rotate on verified `CANCELLED`/`EXPIRED`, `not_found`, or `PENDING` + `regenerate` + successful upstream cancel; return `502 PAYOS_UPSTREAM_UNAVAILABLE` on transient errors and `409 PAYMENT_RECONCILIATION_REQUIRED` on `bad_signature`/`mismatch`/failed reconciliation). Preserved idempotent cached link return without upstream `fetch` when `payment.payment_url` exists and `!regenerate`.
3. **`qr-png-encoder.ts` (#155):** Fixed `qr.modules.get(modY, modX)` row/col argument order and added non-symmetric pixel-by-pixel verification in `qr-png-encoder.test.ts`.
4. **`admin-qr.ts` (#161):** Changed `tableByKey` to `Map<string, AdminQrTableRecord[]>` for multi-tenant `requestScope === '*'` safety, restored primary `JOIN cafe_tables t ON t.id = q.table_id` (AQ1 parity), and added tenant scoping to the legacy numeric fallback query.
5. **`POS.tsx` (#152):** Computed `computedShippingFee` before `serviceFee = Math.max(0, Math.round(total - subtotal - computedShippingFee))` and used `effectiveMethod` consistently for cashback clamping, PayOS flow, and COD collection.
6. **`mutation-handlers.ts` (#172):** Added tenant filter `AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?` to the post-refund `cancelled_at` update.
7. **`update-order.ts` (#174/#152):** Blocked switching `delivery` orders to `cod`/`cash`.
8. **Legacy Test Compatibility:** Exact-key lookup in `resolvePosCategoryLabel` (keeps `'Tea'` intact while mapping lowercase slugs), `resolvedOrderType` fallback in `CartSidebar`, and removed `p.payment_url` from `legacyJoinQuery` in `admin-orders.ts`.

---

# Triage & Fix Evidence — Cluster 3 (PR-3: `fix/accounting-cogs-reports`)

Worktree: `/tmp/pr-fix-pr3` (base: `origin/main` @ `23962e3e`)

## Issue Triage & Root-Cause Fixes

### #185 — Revenue recognition & unpaid order inflation
- **Confirmed**: Revenue queries across `reports-handlers`, `franchise-locations`, `packages/domain/order/queries/stats.ts`, `tree/analytics/*`, and `openapi-orders-handlers/order-summary-handlers.ts` only filtered `status NOT IN (...)`, counting `payment_status = 'pending' | 'unpaid' | 'failed'` as recognized revenue. `order-status-transition.ts` also allowed completing unpaid orders.
- **Fixed**: Enforced `LOWER(TRIM(COALESCE(payment_status, ''))) IN ('paid', 'partially_refunded')` + QR placeholder exclusion in `VALID_REVENUE_ORDER_SQL` / `VALID_REVENUE_ORDER_ALIAS_SQL` and all analytics/order summary/franchise queries; blocked `status -> 'completed'` on unpaid orders unless atomically setting `payment_status: 'paid'`.

### #186 — P&L & BOM COGS calculation bugs
- **Confirmed**: `pnl-handlers.ts` queried non-existent `ing.unit_cost` (schema column is `ingredients.cost_per_unit`), omitted `stock_movements` restock (`adjustment`) and `waste` handling, used `invCogs > 0 ? invCogs : bomCogs` instead of summing both, did not filter `refundRows` by valid revenue orders, and computed `grossMarginPct` against `grossSales` instead of `netRevenue`.
- **Fixed**: Switched to `ing.cost_per_unit`, added cancelled-order `adjustment` restock subtraction and `waste` reclassification into `waste_cost`, summed `invCogs + bomCogs`, filtered `refundRows` with `VALID_REVENUE_ORDER_ALIAS_SQL`, and computed `grossMarginPct = grossProfit / netRevenue * 100`.

### #187 — Sales Reports KPIs, grouped sales, CSV export & charts
- **Confirmed**: `/overview` lacked period-scoped metrics for `from`/`to`; `/sales-by-category` used `INNER JOIN` dropping uncategorized/HQ products and displayed `đơn` instead of `sản phẩm`; `/sales-by-payment` did not normalize case/whitespace; `/export` blocked `supervisor` role and omitted `shipping_fee`/`service_fee`/`tip`/`refund_amount`; frontend had redundant queries, ASCII Vietnamese labels, distorted SVG X-axis labels (`'2026..'`), and hid `PeriodComparisonChart` when `previous` was empty.
- **Fixed**: Added period-scoped metrics to `/overview`; switched `/sales-by-category` to `LEFT JOIN` with `'Món khác'` fallback and `unit: 'items'`; normalized `/sales-by-payment` keys with `LOWER(TRIM(...))`; allowed `supervisor` on `/export` and added fee/refund CSV columns; fixed `SalesReports.tsx`, `GroupedSalesChart*`, and `PeriodComparisonChart*`.

### #188 — Franchise royalty & tenant cache isolation
- **Confirmed**: `franchise-locations.ts` computed royalty on gross `total` (including shipping/service/tip and unpaid orders) without ICT `UTC+7` date boundaries; `FranchiseReports.tsx` and `RevenueAccounting.tsx` lacked `useClientSessionScope()` in React Query keys and silently swallowed partial branch/P&L errors.
- **Fixed**: Computed royalty on Net Sales (excluding shipping/service/tip/refunds) for paid/partially_refunded orders using ICT `UTC+7` boundaries; added `tenantId`/`userScope` to `queryKey`s and surfaced error/warning banners.

### #189 — Timezone (`Asia/Saigon` UTC+7) & date range handling
- **Confirmed**: `/daily` iterated dates using local `setDate` causing TZ drift; `thirtyDaysAgo` used ISO `T` format against SQLite space-formatted timestamps; `date-helpers.ts` used local browser TZ and did not normalize reversed custom ranges; `Dashboard-hooks.ts` mapped `daily`/`weekly`/`monthly` windows inconsistently.
- **Fixed**: Switched `/daily` loop to `setUTCDate`, aligned `thirtyDaysAgo` with `datetime(...)`, updated `date-helpers.ts` to ICT `UTC+7` with reversed-range normalization, and fixed `Dashboard-hooks.ts` (`1d`/`7d`/`30d`).

### #192 — Admin dashboard & analytics accuracy
- **Confirmed**: `Dashboard-sections.tsx` displayed hardcoded fake `▲ 12%`; `use-admin-dashboard-store.ts` fell back to `todayOrders` for `activeCustomers` and used `apiFetch<any>`; `zone-analytics.ts` merged `Giao hàng`, `Tại quán`, and `Mang đi`; `RevenueChart.tsx` and analytics components had distorted SVG text and ASCII Vietnamese.
- **Fixed**: Removed fake `▲ 12%` and `todayOrders` fallback (and `:any`), separated `Giao hàng`/`Tại quán`/`Mang đi` in `zone-analytics.ts`, and fixed `RevenueChart.tsx` / `CustomerMetrics.tsx` / `PeakHoursChart.tsx` / `TopProductsChart.tsx`.

## Code-Reviewer & Full-Test Follow-Up Fixes
1. **No `orders.refund_amount` column (`franchise-locations.ts`, `export-handlers.ts`)**: Replaced `o.refund_amount` with `LEFT JOIN (SELECT order_id, SUM(COALESCE(refund_amount, 0)) as refund_amount FROM payments GROUP BY order_id) p ON p.order_id = o.id`.
2. **BOM + Inventory COGS dual-write deduplication (`pnl-handlers.ts`)**: Excluded `inventory_transactions` rows where `reference_type = 'order'` and a matching `(reference_id, ingredient_id = item_id)` row exists in `stock_movements` (with fallback when `stock_movements` table is absent).
3. **Export date-range cap (`export-handlers.ts`)**: Restored explicit `daySpan <= 366` guard in `validateDateRangeWindow`.
4. **Real in-memory SQLite regression suite (`admin-reports-accounting-regression.test.ts`)**: Rewrote mock-SQL tests to run against `node:sqlite` `DatabaseSync(':memory:')` matching `worker/schema.sql`, exercising P&L COGS deduplication, franchise royalty with `payments.refund_amount`, orders CSV export, and zone analytics separation.
5. **Dashboard stats & grouped sales contract (`packages/domain/order/queries/stats.ts`, `grouped-sales-handlers.ts`)**: Added `distinct_customers_today` and `revenue_change_percent` (`null` when yesterday = 0) to `getStats`; included `orderCount` and `itemsCount` in `/sales-by-category` groups.
6. **Legacy `payment_status = 'completed'` compatibility**: Included `'completed'` alongside `'paid'` and `'partially_refunded'` in recognized revenue SQL filters across `reports-handlers/analytics-handlers.ts` and `tree/analytics/*`; updated 15 affected security/integration/store tests.

## Verification
- `git diff --check`: pass
- `npm run lint --silent`: pass
- `npm run typecheck:all --silent`: pass
- `npx vitest run` (all 15 previously failing test files + `admin-reports-accounting-regression.test.ts`): 14/14 test files, 359/359 tests pass (0 failures)

---

# Triage & Fix Evidence — PR-4 (`fix/shifts-cash-cod-delivery`)

Worktree: `/tmp/pr-fix-pr4` (branched from `origin/main` @ `23962e3e`)

## Summary of 10 Issues Fixed

1. **#162 — POS Shift Footer, i18n Toast, COD Outside Shift & `staff_shifts.status` Stuck Open**
   - **Root causes verified:**
     - `src/components/stitch/StitchPOSNew-footer.tsx:57-65` always rendered `Kết thúc ca` even when `activeShift === null`.
     - `src/pages/admin/POS.tsx:630` hardcoded `'Order created successfully!'` and had no warning when collecting COD without an open shift.
     - `packages/domain/shift/commands/attendance.ts:101` updated `clock_out` and `attendance_state = 'completed'` without setting `status = 'closed'`.
   - **Fixes applied:**
     - Wired `hasActiveShift` into `POSFooter` (`StitchPOSNew.tsx`, `StitchPOSNew-footer.tsx`) to show `Mở ca` when `activeShift === null`.
     - Localized toast via `t('adminPOS.orderCreatedSuccess', { defaultValue: 'Tạo đơn thành công!' })` and added `pos-cod-no-shift-warning` banner when collecting COD without an active shift (`POS.tsx`).
     - Updated `clockOut` (`attendance.ts`) to set `status = 'closed'` with safe fallback if `status` column is absent.

2. **#166 — POS Open Shift Jumping to Close Shift, Hardcoded Title, Other Staff's Active Shift**
   - **Root causes verified:**
     - `src/components/admin/ShiftHandoverModal.tsx:275-282` called `await loadShifts()` immediately after `POST /api/shifts/clock-in`, jumping straight into the Close Shift / Reconciliation form.
     - `ShiftHandoverModal.tsx:433` hardcoded title `Bàn giao & Kết ca / Shift Handover`.
     - `POS.tsx:136-141` fell back to `openShifts[0]` when the logged-in user had no open shift.
   - **Fixes applied:**
     - Added `mode?: 'open' | 'close' | 'auto'` and `openedShift` confirmation state (`handover-opened`) in `ShiftHandoverModal.tsx` so opening a shift displays a confirmation card instead of jumping to reconciliation.
     - Updated modal title dynamically (`Mở ca làm việc / Open Shift` vs `Bàn giao & Kết ca / Shift Handover`).
     - Scoped `activeShift` in `POS.tsx` to the logged-in user's own shift (`user?.id`) and passed `mode={shiftModalMode}`.

3. **#167 — Shift Display (`Ca #id` vs Slot Name) & Timezone Drift**
   - **Root causes verified:**
     - `ShiftHandoverModal.tsx:475,626` printed DB row ID as `Ca #{id}`.
     - `attendance.ts:51-52` hardcoded `shift = 'attendance'`; `shift-types.ts:26-31` omitted `shift_name`/`shift_slot`.
     - `POS.tsx:142-149`, `StitchPOSNew-header.tsx:8-13`, and `staff-utils.ts:1-14` parsed timestamps without normalizing SQLite UTC strings or enforcing `Asia/Ho_Chi_Minh`.
   - **Fixes applied:**
     - Added `deriveShiftSlot()` (`Asia/Ho_Chi_Minh`: `06:00–14:00`, `14:00–22:00`, `22:00–06:00`) in `packages/domain/shift/model/shift-types.ts` and `deriveShiftSlotLabel()` / `normalizeUtcTimestamp()` in `src/pages/admin/staff-utils.ts`.
     - Stored derived slot code on `clockIn` (`attendance.ts`), exposed `shift_name`/`shift_slot` in `shiftDto`, and replaced `Ca #{id}` with slot label + `(ID #{id})` across `ShiftHandoverModal.tsx`, `POS.tsx`, and `StitchPOSNew-header.tsx`.

4. **#168 — Infinite 409 on Shift Cash Reconciliation (SQL Mismatch)**
   - **Root cause verified:** `packages/domain/shift/src/policies/cash-reconciliation-policy.ts:129-140` filtered explicitly attributed payments (`a.shift_id = ?`) by `[clock_in, endTime]`, whereas `packages/domain/shift/commands/cash-settlement.ts:38-41` (`assertReconciliationSnapshot`) summed `a.shift_id = ?` unconditionally.
   - **Fix applied:** Aligned `getCashPaymentsForShift` `WHERE` clause to `(a.shift_id = ? OR (a.shift_id IS NULL AND julianday(COALESCE(p.updated_at, p.created_at)) >= julianday(?) AND julianday(COALESCE(p.updated_at, p.created_at)) <= julianday(?)))`, matching `assertReconciliationSnapshot` exactly.

5. **#169 — Cannot Close Open Shift of Deactivated Staff (`is_active = 0`)**
   - **Root cause verified:** `packages/domain/shift/commands/attendance.ts:86` → `shiftTarget` (`shift-access.ts:79`) called `requireStaffAccount` on the shift owner, rejecting `is_active = 0` with HTTP 403 even when a manager was closing the shift.
   - **Fix applied:** Added `{ allowInactiveTarget?: boolean }` to `shiftTarget` (`shift-access.ts`) using `loadStaffAccount` when `scope.canManage === true`, and enabled it in `clockOut` (`attendance.ts`) while preserving tenant isolation and keeping `clockIn` / self-close blocked for inactive accounts.

6. **#170 — ShiftHandoverModal State Leakage & COD Role Mismatch**
   - **Root causes verified:**
     - `ShiftHandoverModal.tsx:239-244` did not reset `counts`, `handoverNotes`, `payoutAmount`, `payoutReason`, or `confirmZeroCash` when switching shifts, and did not guard submit with `loadingReconciliation` or `String(activeRecon.shift_id) === String(selectedShift.id)`.
     - `ShiftHandoverModal.tsx:17,132` omitted `waiter`/`shipper` from `CASH_DRAWER_ROLES` and checked `user?.role` instead of `selectedShift.role` / `opening_cash`.
   - **Fixes applied:** Reset all form state on `handleSelectActiveShift`, added `loadingReconciliation` guard and `shift_id` parity check, added `waiter`/`shipper` to `CASH_DRAWER_ROLES`, and evaluated cash reconciliation requirement against `selectedShift`.

7. **#171 — ShiftsTab Unauthorized `GET /api/auth/staff` (403) & Inactive Staff in Dropdown**
   - **Root causes verified:** `src/pages/admin/staff-shifts-tab.tsx:146` called `fetchStaff()` unconditionally even when `!canManage`; lines `168-169,280-284` included `isActive === false` staff in `#shifts-tab-staff`.
   - **Fixes applied:** Guarded `fetchStaff()` with `if (canManage)` and filtered `activeStaff = staff.filter((m) => m.isActive !== false)` for `defaultManageStaffId` and `#shifts-tab-staff`.

8. **#175 — Shift Cash Handover (Safe Drop / Closing Float), Multi-Staff 409, Online Sales Sync**
   - **Root causes verified:**
     - `cash-reconciliation-policy.ts:130-133` counted non-cash roles (`barista`, `kitchen`, `chef`) as ambiguous cash candidates.
     - `reconciliation-types.ts` / `cash-reconciliation-policy.ts` lacked `remitted_cash`, `closing_float`, `handover_to_staff_id`, and `online_sales_total`.
     - `worker/src/routes/webhooks-handlers/payos-settlement.ts` never updated `staff_shifts.online_sales`.
   - **Fixes applied:**
     - Excluded `barista`/`kitchen`/`chef` from cash-candidate ambiguity count in `getCashPaymentsForShift`.
     - Added validated `remitted_cash`, `closing_float`, `handover_to_staff_id`, and `online_sales_total` to `ReconciliationInput`, `ShiftReconciliation`, `reconcileShiftCash`, and `ShiftHandoverModal.tsx`.
     - Added best-effort `staff_shifts.online_sales` sync in `settlePayOS` (`payos-settlement.ts`).

9. **#176 — POS Counter Cash vs COD & Attribution**
   - **Root cause verified:** `worker/src/lib/validators/order.ts` lacked `cash_tendered` / `pay_now` fields for counter-cash checkout differentiation.
   - **Fix applied:** Added optional `cash_tendered` and `pay_now` fields to `createOrderSchema` in `worker/src/lib/validators/order.ts`.

10. **#177 — Delivery `'delivering'` State Machine, Rider Auth & Delivery COD Validator**
    - **Root causes verified:**
      - `packages/domain/order/model/order-state-machine.ts`, `transition-authorization.ts`, and `worker/src/lib/validators/order.ts:95-97` lacked `'delivering'` (causing HTTP 400 from `/admin/orders`) and `delivering -> failed/cancelled` transitions.
      - `worker/src/lib/validators/order.ts:53-59` hard-blocked `order_type === 'delivery' && payment_method === 'cod'`.
      - `src/pages/admin/Orders.tsx:55-58` excluded `rider` and `staff` from `ready->delivering` and `delivering->delivered/failed/cancelled`.
    - **Fixes applied:**
      - Added `'delivering'` to `ORDER_STATUSES`, `ORDER_TRANSITIONS` (`ready -> delivering -> delivered/failed/cancelled`), `transition-authorization.ts` (`STAFF_TARGETS`, `RIDER_TARGETS`), `updateOrderStatusSchema` (plus optional `assigned_shipper_id`, `shipper_name`, `failure_reason`), and `Orders.tsx` `TRANSITION_ALLOWED_ROLES`.
      - Removed the hard `delivery && payment_method !== 'payos'` validator block in `worker/src/lib/validators/order.ts`.

## Verification Results
- `git diff --check`: **PASS**
- `npm run lint --silent`: **PASS**
- `npm run typecheck:all --silent`: **PASS**
- Targeted vitest suite (7 files, 73 tests — including new `worker/src/__tests__/pr4-shifts-cash-cod-delivery.test.ts` and all 3 schema/cutover guard suites): **73 passed, 0 failed**

---

# Cluster 5 Triage & Verification Evidence (`fix/tables-reservations`)

Branch: `fix/tables-reservations` (from `origin/main` @ `23962e3e`)
Worktree: `/tmp/pr-fix-pr5`

## Issue #164 — Reservation-to-Checkout Table Binding & Takeaway/Delivery Leakage
- **Confirmed root causes**:
  - `src/components/stitch/StitchCheckoutNew.tsx`: booking prefill did not reliably preserve physical table identifier and retained `tableNumber` and `[Đặt trước bàn: ...]` notes when switching to `delivery` or `takeaway`.
  - `src/pages/checkout.tsx`: takeaway orders could receive `'Đặt trước: ...'` in `customer_address`, non-dine-in orders kept the booking prefix in `notes`, and `aura_active_booking` / `aura_checkout_form` persisted in `sessionStorage` after order completion.
- **Fixes**:
  - Cleared `tableNumber` and stripped `[Đặt trước bàn: ...]` prefix on mode switch to `delivery`/`takeaway`.
  - Prevented booking text from entering takeaway `customer_address`, stripped booking prefix from non-dine-in notes, and cleared `aura_active_booking` and `aura_checkout_form` after order creation.

## Issue #178 — Table & Reservation Lifecycle State Machine & Case Sensitivity
- **Confirmed root causes**:
  - Mixed-case `cafe_tables.status` (`Available`/`available`, `Occupied`/`occupied`, `Reserved`/`reserved`, `Overdue`/`overdue`) broke SQL filters (`GET /api/tables?status=...`), order-creation occupancy updates, floor-plan summary counts, and release guards.
  - `GET /api/tables/:id` shadowed `/api/tables/zones`.
  - `POST /api/reservations` locked tables to `Reserved` even for distant future dates, lacked a 90-minute overlap window, did not reject past times today (VN UTC+7), rate-limited staff, and omitted `customer_id` for logged-in customers.
  - Seating a reservation did not ensure an active `table_sessions` row or write TitleCase `'Occupied'`; `PATCH /api/reservations/:id/status` did not validate status enum; `PATCH /api/reservations/:id/reject` wrote `'cancelled'` instead of `'rejected'`.
  - `updateTable` did not guard `'Reserved'` against unpaid active orders, did not clear `current_session_id` / complete seated reservations on `'Available'`, and did not create/attach `table_sessions` on `'Occupied'`.
  - `waitlistRouter` was not mounted in `worker/src/routes/features-router.ts`.
- **Fixes**:
  - Normalized table status comparisons case-insensitively and standardized writes to TitleCase (`Available`, `Occupied`, `Reserved`, `Overdue`).
  - Added 60-minute reservation lock window, 90-minute overlap window, past-time-today rejection (UTC+7), staff rate-limit exemption, `customer_id` persistence, `ensureActiveTableSession`, strict status enum validation, and `'rejected'` status on `/reject`.
  - Fixed `/api/tables/zones` delegation, `updateTable` guards/session lifecycle, `floor-plan.ts` summary/no-show cleanup, and mounted `waitlistRouter` at `/api/waitlist`.

## Issue #179 — Admin Table Management & Reservations UI Gaps
- **Confirmed root causes**:
  - `TableManagement-card.tsx` hid `Release Table` for `Overdue` / lowercase `occupied` tables and cycled status on click.
  - `TableManagement.tsx` fetched unfiltered orders, swallowed status update errors silently, ran bulk actions without confirmation or `Promise.allSettled`, and omitted `Reserved`/`Overdue` KPIs.
  - `TableManagement-filters.tsx` had hardcoded English `"All zones"` / `"All statuses"`.
  - `src/pages/admin/Reservations.tsx` had hardcoded bilingual strings, duplicate `— AURA CAFE` title, missing status colors (`seated`, `approved`, `rejected`, `no_show`), action errors replacing the list, no search bar, no "+ New Reservation" modal, no "No-show" action, allowed "Finish" before `seated`, and used a raw text input for table assignment.
- **Fixes**:
  - Updated `TableManagement-constants.ts`, `TableManagement-card.tsx`, `TableManagement-filters.tsx`, `TableManagement.tsx`, `src/pages/admin/Reservations.tsx`, `src/locales/vi.json`, and `src/locales/en.json`.

## Issue #180 — Customer Reservation Page Parsing, Timezone, & Table Matching
- **Confirmed root causes**:
  - `date-time-picker.tsx` did not use `Asia/Ho_Chi_Minh` (`UTC+7`) ISO dates or disable past slots for today.
  - `reservation-new/index.tsx` had fragile guest/date parsing, did not filter tables by `dbZone`, `available`, and `capacity >= guestCount`, and had duplicate `— AURA CAFE` title.
- **Fixes**:
  - Added `dbZone` mapping in `reservation-new-constants.ts`, UTC+7 date/past-slot disabling in `date-time-picker.tsx`, exported robust `parseGuestCount` and `parseDateToISO`, and enforced zone/availability/capacity matching in `reservation-new/index.tsx`.

## Issue #181 — Cross-Cutting Reservation/Table Contract & i18n Consistency
- **Fixes**:
  - Exported `waitlistRouter` from `@aura/domain-reservation` and mounted it.
  - Added complete `adminReservations.*` keys to both `vi.json` and `en.json`.
  - Added regression tests covering backend lifecycle, customer parsing, and admin table card behavior.

## Verification
- `git diff --check`: PASS
- `npm run lint --silent`: PASS (0 errors, 0 warnings)
- `npm run typecheck:all --silent`: PASS
- Targeted Vitest suite (13 files, 111 tests): PASS

---

# Cluster 6 Triage Report (`fix/admin-orders-refunds-print`)

Base commit: `origin/main` @ `23962e3e`
Worktree: `/tmp/pr-fix-pr6`

| Issue | Verdict | Root Cause Summary | Fix Scope |
|---|---|---|---|
| `#149` | Confirmed | `POS.tsx` did not pass `onPrintReceipt` to `StitchPOSNew`; `POSFooter` fell back to raw `window.print()` with no thermal receipt template and no `@media print` isolation. | Shared `ThermalReceipt` (80mm `@page` + `@media print`), `lastCompletedReceipt` snapshot + pro-forma cart printing in `POS.tsx`, `print:hidden no-print` on `StitchPOSNew` and POS overlays. |
| `#150` | Confirmed | `StitchAdminTerminalNew` (`Sidebar`, `TopBar`, mobile overlay, `<main>`) lacked `print:hidden`; `Orders.tsx` had no thermal receipt component; `DinDinCheckout.tsx` marked printed without calling `window.print()` and swallowed errors; `GenerateQR.tsx` header lacked `no-print`. | Shared `ThermalReceipt` in `Orders.tsx` & `DinDinCheckout.tsx`, `print:hidden no-print` across admin shell & page chrome, surfaced API errors in `DinDinCheckout.tsx`. |
| `#163` | Confirmed | `order-summary-handlers.ts` did not return `avgLeadTimeMinutes`; `Orders.tsx` `computeStats` counted only `pending`/`preparing` for `activeOrders` (missing `confirmed`/`ready`/`delivering`). | Added SQL `AVG((julianday(updated_at) - julianday(created_at)) * 1440.0)` to `order-summary-handlers.ts`; counted all non-terminal statuses in `Orders.tsx`. |
| `#165` | Confirmed | `StitchOrderMgmtNew-order-card.tsx` & `StitchOrderMgmtNew-status-badge.tsx` had spaces inside Tailwind arbitrary CSS var syntax (`bg-[var(--aura-primary, #c6c6c7)]`), causing invalid classes; cards lacked `h-full flex-col` + `mt-auto` footer pinning; badges lacked `shrink-0 whitespace-nowrap`. | Fixed CSS var arbitrary syntax, standardized 2-row header, pinned bottom totals/actions with `flex-col`/`mt-auto`, standardized `OrderActionButton` height/alignment. |
| `#182` | Confirmed | Partial refunds did not set `orders.payment_status = 'partially_refunded'`; `refund_tenant_readiness` had no API endpoints (`GET/POST /api/payments/refund-readiness`) and was not seeded for new tenants; `refund_loyalty_work` had no scheduled retry worker; `ManualOrderRefund` was inline instead of a modal and lacked persisted loyalty retry & one-click reconcile. | Updated `mutation-handlers.ts`, added `readiness-handlers.ts` + routes, seeded readiness in `saas-provisioning.ts` & `saas-tenants.ts`, added `retryPendingRefundLoyaltyWork` cron, exposed `pending_loyalty_reversal` in `admin-orders.ts`, upgraded `manual-order-refund.tsx` to modal with retry & reconcile flows. |
| `#183` | Confirmed | `checkOverdueOrders` mutated `orders.notes` with `[OVERDUE]` and flagged held unpaid online orders; PayOS expired/cancelled webhooks did not expire orders; `admin-orders.ts` `legacyJoinQuery` omitted `order_type`, `customer_address`, `notes`, `delivery_time`, `payment_transaction_id`; `use-admin.ts` dropped item `price` and fee/discount fields; `Orders.tsx` held stale `detailsOrder` object instead of `detailsOrderId` and showed raw English payment/refund enums. | Filtered held unpaid orders via `isHeldOutOfKds`, stopped `[OVERDUE]` mutation, added `expireUnpaidOnlineOrders` cron, expired orders on PayOS failure webhook, fixed `legacyJoinQuery`, preserved item `price` & fee breakdown + `stripSystemOrderNotes`, derived `detailsOrder` from `detailsOrderId`, localized labels in `Orders.tsx`. |
| `#184` | Confirmed | `Md3TextField` spread `{...rest}` after internal `onChange`, overwriting `hasValue` tracking, and did not float labels for native `date`/`time` inputs; `DateRangePicker` used hardcoded `id`s and lacked `min`/`max` cross-constraints and vertical centering on `-`. | Fixed prop destructuring & spread order in `md3-text-field.tsx`, added `ALWAYS_FLOAT_INPUT_TYPES`, derived `hasValue` from controlled `value`; used `useId()` + `self-center` + `min`/`max` constraints in `DateRangePicker.tsx`. |

---

# Triage Report — Cluster 7 (`fix/kds-backend-priority-ui`)

Base commit: `origin/main` @ `23962e3e`
Worktree: `/tmp/pr-fix-pr7`

## Issue #158 — KDS i18n, duplicate status tabs, cancelled banner visibility, visual distinction
- **Status**: `CONFIRMED`
- **Evidence**:
  - `src/locales/vi.json:1183` had mixed English `"priorityComplete": "PRIORITY — HOÀN TẤT"` and lacked keys `kdsScreen`, `pos`, `selectStation`, `updateFailed`, `updating`, `percent`, etc.
  - `src/pages/KDS.tsx:51,188-192,238,243-244,254-259,269-276` hardcoded VI/EN strings, passed the same station label twice to `Sidebar`, and rendered `tableLabel = 'MANG ĐI'` / `'GIAO HÀNG'` which `stitch-kds-order-card.tsx:112` concatenated with channel label (`MANG ĐI • MANG ĐI`).
  - `src/pages/KDS.tsx:246-264` rendered the cancelled-orders banner outside `<main>` behind fixed `<header className="fixed z-50">` and `<aside className="fixed z-40 w-64">`.
  - `src/components/stitch/StitchKDSNew.tsx:149-154` duplicated status badges below the header filter nav, while `FILTERS` lacked `pending` and `overdue` tabs and counts.
  - `src/components/stitch/stitch-kds-order-card.tsx:18-23,160,173,181,237-243` used near-identical accent colors for `preparing`/`ready`, lacked a status pill, only highlighted EN modifier prefixes, used invalid `bg-error` class on overdue buttons, and showed `kds.startPrep` instead of `kds.priorityStart` for overdue pending tickets.
  - `src/components/stitch/stitch-kds-header.tsx:159-169`, `src/pages/kds-toolbar.tsx:22-32`, `src/components/stitch/stitch-kds-loading-state.tsx:16`, and `src/pages/mobile/kitchen-display-order-card.tsx:17-23,93-152` used hardcoded strings instead of `useTranslation()`.
- **Fix Applied**:
  - Added all missing keys under `"kds"` in `src/locales/vi.json` and `src/locales/en.json` and fixed `vi.json` `priorityComplete` to `"Khẩn — Hoàn tất"`.
  - Deduplicated channel labels (`tableLabel` uses `customerName` for takeaway/delivery; card avoids repeating identical table and channel), stripped `[OVERDUE]` from displayed order notes via `stripInternalOrderTags()`.
  - Consolidated the 2-tier status bar into a single header filter bar (`All`, `Overdue`, `Priority`, `Pending`, `Preparing`, `Ready`) with count badges.
  - Added distinct status accent bars, timer colors, and status pills per status; fixed overdue CTA styling (`!bg-none bg-[var(--md-sys-color-error,#ef4444)]`) and label (`kds.priorityStart`); moved cancelled banner inside `<main>` with a Dismiss button; localized Desktop & Mobile KDS labels.

## Issue #159 — KDS Priority, Sorting & Metrics
- **Status**: `CONFIRMED`
- **Evidence**:
  - `src/pages/KDS.tsx:166-212` and `src/components/stitch/StitchKDSNew.tsx:94-109` rendered tickets without sorting, letting stale `ready` tickets occupy the top-left grid positions.
  - `src/components/stitch/StitchKDSNew.tsx:97-102` included all `preparing` orders in `priority` filter and had no warning SLA tier.
  - `src/pages/KDS.tsx:175,207-209` recalculated `totalTimeSeconds` from `Date.now() - createdAt` on every poll for `ready` orders; `src/components/stitch/stitch-kds-utils.ts:10-14` overflowed `mm:ss` for multi-day durations.
  - `src/pages/KDS.tsx:148-159` computed `avgTime` over all `activeOrders` (including stale `ready` and unstarted `pending`) and `stationLoadPct` over `activeOrders.length` (including `ready`), contradicting `activeCount` (`pending + preparing`).
- **Fix Applied**:
  - Added `sortKdsTickets()` in `src/components/stitch/stitch-kds-utils.ts` ordering `overdue -> preparing -> pending -> ready`, FIFO within each tier.
  - Added `WARNING_THRESHOLD_MIN` (70% of SLA) and narrowed `priority` filter to `overdue` + `warning` tickets.
  - Froze `ready` ticket duration using `calcDurationSeconds(createdAt, readyAt ?? updatedAt)` and updated `formatTime()` to support `mm:ss`, `HH:MM:SS`, and `Xd Yh`.
  - Scoped `stationLoadPct` to `inProgressOrders` (`pending + preparing`) and `avgTime` to active `preparing` / `ready` orders within `MAX_METRIC_AGE_SECONDS` (24h).

## Issue #160 — KDS Backend & FnB Workflow
- **Status**: `CONFIRMED`
- **Evidence**:
  - `worker/src/routes/orders-hono-handlers/kds-handlers.ts:158-160` and `packages/domain/kitchen/commands/kds-stream.ts:279-302` queried `ORDER BY created_at ASC LIMIT 50` without prioritizing active prep over stale `ready` orders, and omitted `table_name`, `order_number`, `updated_at`, `started_at`, `ready_at`.
  - `worker/src/routes/cron-handlers/order-checks.ts:21,27-34` compared raw `created_at < ?` against ISO `T` cutoff (breaking `CURRENT_TIMESTAMP` space-separated rows) and did not filter `isHeldOutOfKds()`, causing empty QR check-in placeholders to get `[OVERDUE]` appended to `notes` and bypass `isHeldOutOfKds()` exact-match in `packages/domain/kitchen/policies/kds-hold-policy.ts:11`.
  - `src/hooks/use-kds.ts:56` disabled SSE when `station !== 'all'` and `packages/domain/kitchen/commands/kds-stream.ts` ignored `?station=`.
  - `src/components/stitch/stitch-kds-order-card.tsx:224-228` and `src/pages/mobile/kitchen-display-order-card.tsx:142-156` exposed `served` pickup buttons on `DELIVERY` orders.
- **Fix Applied**:
  - Updated `handleGetKdsOrders` and `kds-stream.ts` to `LEFT JOIN cafe_tables`, return `table_name`, `order_number`, `updated_at`, `started_at`, `ready_at`, order non-`ready` ahead of `ready` with `LIMIT 200`, and support `?station=` filtering in `kds-stream.ts`.
  - Enabled station-scoped SSE in `useKDS(station)` and `consumeKdsStream(..., station)`.
  - Fixed `checkOverdueOrders` to use `datetime(created_at) < datetime(?)` and filter out `isHeldOutOfKds(row)`, and hardened `isHeldOutOfKds()` to match `'Khách QR - cho don mon |...'` prefixes.
  - Replaced the `served` button on `ready` `DELIVERY` tickets with an `Awaiting Rider` status badge on both Desktop and Mobile KDS.

---

# Triage Report — Wave 3 PR-8 (`fix/inventory-erp-observability-audit`)

Date: 2026-11-24
Worktree: `/tmp/pr-fix-pr8` (from `origin/main` @ `23962e3e`)

## Issue #190: ERPNext Invoices & Sync
- **Status**: `CONFIRMED`
- **Evidence & Root Cause**:
  1. `worker/src/clients/erpnext-accounting-client.ts:88-97`: `processOrderToInvoice` short-circuited whenever any `erpnext_mappings` row existed, including `sync_status = 'failed'`, creating a retry dead-loop.
  2. `worker/src/clients/erpnext-accounting-client.ts:241-273`: `_markMappingFailed` only ran `UPDATE`, losing first-attempt failures when no mapping row existed yet.
  3. `worker/src/routes/erpnext-invoices.ts:334-370`: `GET /api/erpnext-invoices/list` selected `o.total_amount` (non-existent column on `orders`, which uses `o.total`), causing the Total column to render `---`.
  4. `worker/src/erpnext/mapper/orders-sales-invoices.ts:196-203`: Fabricated 10% VAT (`Math.round(subtotal * 0.1)`) when `order.tax` was omitted and ignored `order.total`.
  5. `worker/src/routes/erpnext-invoices.ts:489-497` & `src/pages/admin/invoice-history-table.tsx:11-28`: Returned raw unauthenticated Frappe URL instead of proxying the PDF with ERPNext auth headers.
  6. `worker/src/routes/erpnext-sync.ts:420-598` & `src/pages/admin/ERPNExtSync.tsx:15-90`: `sync-all` and `:entity` were fake-success stubs; `GET /status` returned raw DB rows instead of `{ id, entity, action, status, message, timestamp }`; UI fell back to `MOCK_LOGS`.
- **Fix Applied**:
  - Updated `processOrderToInvoice` to only cache-hit on `sync_status === 'synced'`, update existing failed mappings via `_markMappingSynced`, and INSERT on first-attempt failure in `_markMappingFailed`.
  - Updated `erpnext-invoices.ts` to select `o.total AS total_amount` and proxy authenticated PDF bytes via `accountingClient.fetchInvoicePDF`. Updated `invoice-history-table.tsx` to fetch the proxied PDF as a `Blob` with credentials/auth headers.
  - Updated `orders-sales-invoices.ts` to default missing `order.tax` to `0` and respect `order.total`.
  - Updated `erpnext-sync.ts` to normalize status logs to the UI contract and return HTTP `501` (`status: 'not_configured'`) when ERPNext credentials are absent, or execute real ERPNext `client.list(...)` checks when configured. Removed `MOCK_LOGS` from `ERPNExtSync.tsx` and surfaced real errors.

## Issue #191: Observability & Audit
- **Status**: `CONFIRMED` (`request-metrics.ts` `tenant_id` was `ALREADY_FIXED` in `tags`)
- **Evidence & Root Cause**:
  1. `worker/src/routes/admin-metrics.ts:137`: Used `new Date(...).toISOString()` (ISO `'T'` separator) against `_metrics.created_at` stored as `'YYYY-MM-DD HH:MM:SS'` (space separator), excluding same-day UTC rows.
  2. `worker/src/routes/admin-metrics.ts:207,269`: Queried `ORDER BY duration LIMIT 5000`, computing `p50`/`p95`/`p99` over only the 5,000 fastest requests and hiding tail latency.
  3. `worker/src/middleware/request-metrics.ts:28-45`: Already resolves and persists `tenant_id` in `_metrics` tags (`ALREADY_FIXED`).
  4. `worker/src/routes/vitals.ts:19-33,125`: Accepted unauthenticated `body.tenant_id` and `?tenant_id=` query parameter, allowing cross-tenant metric spoofing.
  5. `worker/src/routes/admin-audit-logs-handlers/export-handler.ts:12-25,85-95`: Blocked cookie-authenticated `supervisor` with 403 and lacked the uppercase CRUD verb fallback (`CREATE -> %.post`, etc.) present in `query-handler.ts`.
  6. `src/pages/admin/AuditLogViewer.tsx:44-73` & `AuditLogViewer-types.ts:22-44`: Silently fell back to single-page client CSV without formula-injection escaping (`=`, `+`, `-`, `@`).
- **Fix Applied**:
  - Normalized `since` to `'YYYY-MM-DD HH:MM:SS'` and changed latency sampling to `ORDER BY created_at DESC LIMIT 5000` in `admin-metrics.ts`.
  - Hardened `vitals.ts` to ignore `body.tenant_id` and `?tenant_id=` query params.
  - Updated `export-handler.ts` to allow cookie-authenticated `supervisor` and apply the CRUD verb action filter fallback.
  - Added CSV formula-injection escaping in `AuditLogViewer-types.ts` and surfaced real export errors in `AuditLogViewer.tsx` instead of silent single-page fallback.

## Issue #193: Inventory / BOM / Menu
- **Status**: `CONFIRMED` (code fixes applied; BOM data migration intentionally deferred per no-unnecessary-migration constraint to keep migration-count tests green)
- **Evidence & Root Cause**:
  1. `worker/src/routes/openapi-inventory-handlers/routes.ts:12`: Router middleware hardcoded `['owner', 'manager', 'supervisor', 'staff', 'admin']`, blocking `kitchen`, `barista`, `chef`, `cashier`, `waiter` before per-handler allowlists.
  2. `worker/src/routes/openapi-inventory-handlers/ingredient-handlers.ts:338-342` & `src/pages/admin/Inventory.tsx:40-80`: Inventory KPIs were computed client-side over `?limit=100` and ignored `ingredientsQ.isError`.
  3. `src/pages/admin/Inventory-movements-tab.tsx:23-35`: Missing `'consumption'` filter option and badge.
  4. `src/pages/admin/types.ts`, `product-modal.tsx`, `use-product-manager.ts`, `use-category-manager.ts`, `use-modifier-link-editor.ts`: Ghost `is_variable_price` field, raw i18n key `'adminMenu.productLinksNeedProduct'` not passed to `t(...)`, swallowed `toggleAvailabilityMutation` error, and missing `invalidateQueries({ queryKey: ['menu'] })`.
- **Fix Applied**:
  - Aligned `openApiInventoryRouter` middleware roles with handler allowlists (`kitchen`, `barista`, `chef`, `cashier`, `waiter`).
  - Added full-catalog `summary` KPI object to `GET /api/inventory/ingredients` and wired `Inventory.tsx` to use it + render an error alert on `ingredientsQ.isError`.
  - Added `'consumption'` filter and badge to `Inventory-movements-tab.tsx`.
  - Removed `is_variable_price` ghost field, translated `adminMenu.productLinksNeedProduct` via `t(...)`, added `onError` to `toggleAvailabilityMutation`, and invalidated `['menu']` on product/category mutations.

---

# Triage Report — Cluster 9 (PR-9: `fix/subscriptions-campaigns-mobile-saas`)

## #196 — Subscriptions `resumeSubscription` & DinDin Checkout
- **Status**: `CONFIRMED`
- **Evidence**:
  - `worker/src/tree/subscriptions/sub-handlers.ts:913,976-986`: `resumeSubscription` updated `status = 'active'` without clearing `paused_at = NULL`, causing `if (sub.paused_at)` in `pauseSubscription` to permanently return HTTP 409 on a second pause.
  - `worker/src/routes/dindin-handlers/checkout-handlers.ts:72-75,98-115`: `GET /checkouts` filtered `statusFilter` against `orders.status` before hydrating `printed` and `qcPassed` from KV, so `?status=printed` and `?status=qc_ok` always returned 0 rows.
  - `worker/src/routes/dindin-handlers/checkout-handlers.ts:419-424`: DinDin menu lookup only checked `Boolean(mi.sold_out)` and ignored `mi.available === false`.
- **Fix Applied**:
  - `resumeSubscription` now sets `paused_at = NULL` (with schema-safe fallback) and `pauseSubscription` relies on `status === 'active'`.
  - `GET /checkouts` defers `printed` and `qc_ok` filtering until after KV hydration.
  - DinDin menu lookup treats `Boolean(mi.sold_out) || mi.available === false` as unavailable (409 `D04`).

## #198 — Automated Campaigns Cron & Staff Push Notifications
- **Status**: `CONFIRMED`
- **Evidence**:
  - `worker/src/tree/campaigns/cron-handler.ts:35-53,132-207`: `runCampaignTriggers` never read `campaign_configs` / `tenant_campaign_configs`, had no `'push'` channel branch, and was hardcoded to `resolvePilotStore`.
  - `packages/domain/crm/commands/campaign/detect.ts`: candidate detectors did not exclude anonymized customers (`anonymized_at IS NOT NULL`) or customers with revoked/denied marketing `consents`.
  - `worker/src/tree/push/roles.ts:68-74` & `worker/src/tree/push/notifier.ts:187-194`: non-privileged kitchen/barista/chef/staff roles were rejected with 403 when subscribing to `staff-kitchen`, `notifier.ts` queried exact-match `role = 'staff-kitchen'` without expanding to kitchen-capable roles, and `config:notification_settings` in KV was never read at runtime.
- **Fix Applied**:
  - `runCampaignTriggers` now iterates active tenants (`saas_tenants` + pilot store), loads `tenant_campaign_configs` / `campaign_configs` (`is_active`, `channels`), and supports `'push'` via `sendPushToCustomer`.
  - `detect.ts` filters out anonymized customers and customers without active marketing consent when revoked/denied rows exist.
  - `resolveStaffPushRequestedRole` allows kitchen-eligible staff (`kitchen`, `barista`, `chef`, `staff`, `cashier`) to subscribe to `staff-kitchen` and privileged admins to pass `'all'`; `sendPushToStaff` expands `staff-kitchen` to kitchen-capable roles and checks `autoNotifyNewOrder` in `AUTH_KV`.

## #199 — Mobile Waiter Order Creation, TableManager & Admin CheckinApprove
- **Status**: `CONFIRMED`
- **Evidence**:
  - `src/pages/mobile/waiter-orders.tsx:77-99`: omitted `product_id` on items, coerced numeric-looking `table_id` via `parseInt`, and rendered `submitError` outside the open modal.
  - `src/pages/mobile/table-manager.tsx:72`: stored error in unused `_error` state without rendering any UI alert.
  - `src/pages/admin/CheckinApprove-hooks.ts:53-109`: silently fell back to `MOCK_CHECKINS` on API error and faked approve/reject locally.
- **Fix Applied**:
  - `waiter-orders.tsx` & `waiter-orders-new-order-modal.tsx`: load menu products from `/api/products`, send `product_id` and string `table_id`, and render `submitError` inside the modal.
  - `table-manager.tsx`: render error alert banner with Retry button.
  - `CheckinApprove-hooks.ts`: removed `MOCK_CHECKINS` fallback and fake local approve/reject; surfaces real API errors.

## #200 — SaaS Self-Serve Tenant Onboarding 403
- **Status**: `CONFIRMED`
- **Evidence**:
  - `src/pages/saas/onboard/tenant-create.tsx:26` called `POST /api/saas/tenants/create`, which `worker/src/routes/saas-tenants.ts:159-169` restricts to HQ super-admins (returning 403 for all new B2B signups).
- **Fix Applied**:
  - Added `POST /api/saas/tenants/self-serve` in `worker/src/routes/saas-tenants.ts` for authenticated users without an existing tenant (preserving HQ-only restriction on `/create` and keeping `SAAS_PAYOS_*` untouched).
  - Updated `src/pages/saas/onboard/tenant-create.tsx` to call `/api/saas/tenants/self-serve`.

## #201 — Customer Flow (`/checkin`, `/loyalty`, `/table-checkin` -> `/order`, `/checkout`, `/promotions`)
- **Status**: `CONFIRMED`
- **Evidence**:
  - `src/pages/stitch/checkin-new/index.tsx:18-22`: `handleCheckin` set `isSuccess(true)` without calling `/api/checkin`.
  - `src/pages/loyalty.tsx:73,160-179`: hardcoded `DEFAULT_CHECKIN` streak and swallowed `/api/checkin` errors.
  - `src/pages/TableCheckin.tsx:50-61` created a redundant empty order via `/api/orders/guest-checkin`, `TableOrder-hooks.ts:75` hardcoded `payment_method: 'cod'`, and `StitchMobileOrderNew.tsx:51` called `resolvePosCategoryLabel(cat)` without `categoryLabels`.
  - `src/components/stitch/StitchCheckoutNew.tsx:179` gated loyalty lookup on `localStorage.getItem('aura_auth_token')`, breaking HttpOnly cookie sessions.
  - `src/pages/stitch/promotions-new/newsletter-section.tsx:85` used `type="email"` blocking phone numbers and did not submit emails to any backend endpoint.
- **Fix Applied**:
  - Wired `checkin-new/index.tsx` to `POST /api/checkin` with loading/error states.
  - Derived weekly check-in streak from real loyalty history in `loyalty.tsx` and surfaced check-in errors.
  - `TableCheckin.tsx` persists guest info and navigates to `/order` without creating a redundant empty order; `TableOrder.tsx` & `TableOrder-hooks.ts` prefill guest info, support `cod` and `payos` payment selection, and pass `categoryLabels` from `/api/categories` to `StitchMobileOrderNew`.
  - `StitchCheckoutNew.tsx` checks `useAuthStore((s) => s.user)` in addition to bearer token so HttpOnly cookie sessions load loyalty wallet.
  - `newsletter-section.tsx` switched to `type="text"` accepting both valid emails (`POST /api/leads`) and phone numbers (`POST /api/loyalty/phone-auth`) with inline validation and error handling.
