# Changelog

Tất cả các thay đổi đáng kể của dự án F&B Caffe Container được ghi lại tại đây.

## [Unreleased]

### CI lint, inventory compile/runtime repairs — local only (2026-12-07)

- **fix(lint)** — Resolve unused bindings without relaxing the zero-warning gate. Local `npm run --silent lint` passes with zero warnings.
- **fix(inventory)** — Wire schema-adapter expressions into ingredient fallback queries, explicitly type optional KPI summary, restore response summary aliases and retain tenant-verified filtered rows. Correct non-batch stock-movement INSERT bindings to use the current loop entry (`e`).
- **fix(cron)** — Supply job names to six scheduled `safeWait` calls.
- **fix(inventory-compilation)** — Remove duplicate `buildPutStmts`/`putAttempts` blocks and local declarations in `inventory-recipe-policy.ts` and `inventory-crud.ts` that blocked test compilation.
- **Verification boundary:** Coordinator reports all-project typecheck exit 0 (clean HEAD: exit 2), lint exit 0 with zero warnings, and full tests **6,999 passed / 68 failed** (clean HEAD: 6,920 passed / 147 failed; 79 fewer failures). Remaining inventory-integrity failures (#242, #243, deep-audit scenarios 6–7) were reproduced on clean HEAD and are not regressions from these repairs; the full suite remains failing. Build and readiness-gate results are not established here. Repairs exist only in the current `feat/inventory-integrity-wip` checkout; PR #309's failed run `47745830346` used head `027c1c0f` on `fix/managemenu-redesign-md3-issue212` via a synthetic merge. Local results do not establish PR #309 CI success. No commit, push or deployment performed.

### POS checkout recovery & migration integrity — local branch (2026-12-06)

- **fix(pos, high)** — Separate accepted orders from payment-link creation. Consume the accepted cart once, persist only tenant/operator-scoped opaque order references and draft hashes, and reuse the order-create `Idempotency-Key` after uncertain network outcomes. Missing WebCrypto blocks submission instead of sending an unprotected order.
- **fix(pos-payment)** — Restore and reconcile pending PayOS orders on mount, focus and polling even with the QR dialog minimized. Shared recovery publishes late acceptance and preserves submission locks across same-operator session refreshes even without browser storage. Link retry/cancellation share a synchronous lock; paid, terminal and missing orders clear recovery state without erasing the next cart or customer. Stale responses after settlement or a session change cannot reopen QR.
- **fix(pos-validation)** — Repeated delivery validation refocuses the first invalid field; checkout locks prevent duplicate submissions. Receipt shipping, service fee and cashback use the same checkout calculation, including the PayOS minimum remainder.
- **fix(migrations, high)** — Guard catalog/integration rebuilds and rollbacks against schema drift, unknown dependencies, incompatible legacy keys and row loss. Preserve populated child rows, exact rollback metadata and allocator high-water marks; generate text IDs for new ERPNext mappings. Runtime rollback retains append-only audit enforcement, inventory-owned schema and customer-facing table data. See `runbook-d1-backup-restore.md` for explicit rollback boundaries.
- **fix(migration-tools)** — Mask SQL literals/comments when identifying executable DDL, reject ambiguous single-quoted schema identifiers, and validate checksum-pinned runtime trigger definitions before preparing residual resume SQL. ERPNext accounting accepts both legacy numeric and new text mapping IDs and keeps successful scoped misses tenant-scoped.
- **fix(d1-tools, high)** — Require explicit mode/database and reject ambiguous CLI arguments before Wrangler. Local backups never call Time Travel; exports use unique private directories and remote bookmark JSON is validated. SQL imports require exact mode/target confirmation, pin config/state and preserve invocation failures. Offline CLI tests validate routing only; remote recovery remains unverified.
- **Release boundary:** Local changes only. Remote D1 migrations, production deployment, commit, push and merge have not been performed. Cash-drawer hardware wiring remains outside this change.

### POS currency display consistency & safe explicit D1 migration resume (2026-11-22)

- **fix(pos)** — Format POS amounts consistently as VND, including empty-cart totals and amounts below 1,000; remove amount-based switching to USD (`src/components/stitch/StitchPOSNew-types.ts`). Display-only correction; checkout calculations remain unchanged.
- **fix(migrations)** — Add opt-in `--resume-existing` (`worker/scripts/apply-migrations.sh`, `worker/scripts/prepare-migration-resume.mjs`) for two checksum-pinned additive migrations. Verify full column/table/index definitions before skipping existing DDL; reject schema drift and failed/incomplete metadata queries. Import remaining original SQL once per migration using cleaned-up private temporary files, stop on failure, and retain offline dry-run/default execution guards. Canonical migration SQL remains unchanged.

### Financial integrity & issues #79/#82/#90–#102 remediation — deployed to production (`37e9b80b`, 2026-11-22)

- **fix(cod-cutoff)** — COD settlement pins and transactionally revalidates the collecting shift, reconciliation cutoff and prior payment snapshot; order/payment writes, immutable attribution and exact-shift counters roll back together on lost eligibility. Already-paid retries do not recollect or increment counters. Source-compatible collection without a shift is retained; missing known-shift financial schema fails closed.
- **fix(cash-reconciliation)** — Publish the reconciliation cutoff and validate the ledger snapshot in one batch, including a zero-row INSERT assertion. Add real-SQLite race, ignored-write, rollback and replay regressions.
- **fix(manual-refund)** — Batch the payment CAS, durable bank-transfer reference, pending loyalty work and tenant-scoped full-refund order update. Historical manual refunds require explicit whole-tenant reference reconciliation/readiness; no tenant is enabled automatically. A repeated reference may resume pending loyalty work without settling money twice.
- **fix(refund-loyalty)** — Add a transfer-keyed atomic tranche reversal path with cumulative entitlement and contention guards while retaining legacy reversal callers (`reverseAccrual` reconstructs gross entitlement from `cashback_earn` audit metadata and ignores zero-earned pre-accrual audit rows). Forward migration `20261121_03_refund_atomicity_and_loyalty_work.sql` covers installations with the original ledger already applied.
- **fix(loyalty-credit)** — Commit tier/account credits, tenant-scoped accrual ledgers, and order accrual metadata in one batch. Late accrual after partial pre-accrual refunds atomically coordinates with `refund_loyalty_work` (with chronological mixed-timestamp ordering, snapshot CAS retry, and exact cumulative rounding) to mint only the remaining net entitlement with zero overcredit window; full refunds or ineligible orders abort before wallet creation.
- **fix(reward-redemption)** — Commit balances, quota and voucher issuance together across both OpenAPI and customer `/api/loyalty/redeem` endpoints, consuming remaining canonical stock and enforcing independent lifetime caps.
- **fix(voucher-listing)** — Merge and deduplicate legacy (`user_rewards`) and canonical (`loyalty_redemptions`) vouchers across listing and `/api/loyalty/summary` (supporting both `code` and `voucher_code` columns, preserving tenant isolation on asymmetric schemas, and failing closed on transient database errors).
- **fix(pr103-105-parity)** — Consolidated all fixes from PR `#103` (`b8366c99`, issues `#79`, `#82`, `#90`–`#96`) and PR `#105` (`0d9e6e9e`, issues `#97`–`#102`), including standalone non-default NOWPayments invoice settlement/refunds, pre-mutation reservation customer-edit tenant guards, `updated_at` table-session schema probing, Mixpost per-run attempt caps, and POS legacy fallback `+84`/`0` phone-variant ambiguity detection.
- **Verification & Production Deploy (`37e9b80b`, PR `#106`):** Hosted CI (`44981478525`) and local CI green (`620/620` files, `6,248/6,248` tests, `59/59` local payment loopback, `2/2` Playwright smoke, 0 review findings). Production D1 `fnb-caffe-db` backed up (`PITR 000059c0-00000000-0000512b-9dd4c58205638e4ea6dfab6a505bf078`) and migrated (`20261119_02`, `20261121_01`, `20261121_02`, `20261121_03`); Worker `aura-space-worker` canary-verified and promoted 100% (`44babe91-1e5f-42fd-b3cb-a6590b0c74fb`, baseline rollback `4ee2026f-5f5b-4263-91f6-1a8a8d05a3b0`); Pages `fnb-caffe-container` (`https://auraspace.cafe`) deployed (`32a30b2e-f0f8-41f7-907e-1fe8f4b5608e`, baseline rollback `9aac526c-c385-4d69-ac38-9384f13a57d9`). Live read-only HTTP + Chrome smoke passed (0 page/server errors). `refund_tenant_readiness` intentionally remains empty (fail-closed) pending witnessed shop UAT.

### 🚀 SaaS v3.1.1 Pilot Readiness & Issue #79 Discovery/Contrast Hygiene — Local Branch (2026-11-20)

> **Status:** Local changes on `feat/saas-v3-1-1-pilot-readiness` stacked on SaaS v3.1 (`d963317`). Verification status tracked after full local gate run.

- **feat(tenant-table-qr)** — `worker/src/lib/saas-provisioning.ts`, `worker/src/lib/admin-qr-payload.ts`, and `worker/src/routes/admin-qr.ts` atomically seed `table_qr_codes` on tenant signup and encode permanent storefront URLs (`/s/<encoded-slug>?table=<encoded-code>`) for verified non-default tenants without requiring `QR_SIGNING_SECRET`, while preserving flagship `'default'` expiring HMAC-signed `/api/qr/:slug` behavior, HQ explicit tenant overrides, and cross-tenant isolation. `src/pages/admin/GenerateQR.tsx` and `GenerateQR-qr-card.tsx` remove hardcoded flagship copy and decorative non-scannable SVG QR fallbacks, surfacing explicit error/retry states and blocking `window.print()` on failed QR loads.
- **fix(payment-and-owner-guards)** — `packages/domain/payment/commands/payos-attempt.ts` resolves decrypted per-merchant PayOS credentials for non-default tenant attempt cancellations without falling back to flagship `PAYOS_*` credentials, preserving local D1 CAS closure. `worker/src/lib/staff-account-mutation.ts` requires an active backup owner with a non-empty `password_hash` inside the atomic SQL guard so passwordless seed records cannot unlock last-owner lockout.
- **feat(storefront-whitelabel-seo)** — `src/components/stitch/shell-config.ts`, `src/components/cart/cart-bottom-bar.tsx`, `src/components/shared/route-seo-manager.tsx`, `src/pages/saas/storefront.tsx`, and `storefront-payment-return.tsx` hide flagship chrome/cart on `/s/:slug`, isolate tenant SEO tags, clean up stale markdown alternates, add deduplicated route `BreadcrumbList` JSON-LD, verify untrusted PayOS return query params against server order state without exposing order tokens in URLs, sanitize media/payment URLs, differentiate 404 vs retryable errors, and enforce `>= 44x44px` touch targets.
- **feat(admin-saas-settings)** — `src/components/stitch/StitchAdminTerminalNew-constants.ts`, `admin-nav-visibility.ts`, `StitchAdminTerminalNew-sidebar.tsx`, `worker/src/lib/saas-webhook-url.ts`, `worker/src/routes/saas-commercial.ts`, and `src/pages/admin/SaasSettings.tsx` add role/tenant-filtered sidebar links (`/admin/saas-settings`, `/admin/hq-saas`, clarified `/admin/subscriptions`), return trusted direct Worker PayOS webhook URLs, and harden `SaasSettings` with error retry, draft preservation, synchronous in-flight locks, validated VietQR preview, and pending-invoice PayOS checkout resume.
- **fix(discovery-and-kds-contrast)** — Mirrored all 11 private `Disallow` paths under `OAI-SearchBot`, `Claude-SearchBot`, and `PerplexityBot` in `public/robots.txt` and `robots.txt` (RFC 9309 parity), added `scripts/check-discovery-surfaces.mjs`, and raised KDS `ready` badge contrast (`src/components/stitch/stitch-kds-utils.ts`) from `2.80:1` to `8.70:1` across `:root` and `[data-shell="ops"]`.

### 🚀 SaaS v3.1 Activation, Storefront Payments & Lifecycle Telemetry — Local Branch (2026-11-19)

> **Status:** Local changes verified on `feat/saas-v3-1-activation-payment-telemetry`: lint, all-project typecheck, frontend build, Worker dry-run, and serial CI coverage run passed (588 files / 5,826 tests; targeted SaaS v3.1 + VietQR: 19 tests). Final read-only review reported no open findings in the inspected scope. Production rollout (Cloudflare secrets, remote D1 migration `20261119_02_saas_commercial_v3.sql`, Worker/Pages deploy, issues `#79`/`#82`) not executed and gated on explicit confirmation.

- **feat(saas-storefront-pay)** — `GET /api/saas/storefront/:slug` (`worker/src/routes/saas-commercial.ts`) exposes safe public VietQR fields (`bankBin`, `bankAccountNo`, `bankAccountName`, `bankName`, `hasBankTransfer`) and `hasPayos` without leaking encrypted secrets. `/s/:slug` guest checkout (`src/pages/saas/storefront.tsx`, `src/pages/saas/storefront-payment-card.tsx`, `src/lib/vietqr.ts`) uses clean unauthenticated `fetch` (`credentials: 'omit'`), supports `cod` / `vietqr` (`buildStorefrontVietQrUrl`) / `payos` (`POST /api/payment/create-link` with `X-Order-Token`), and falls back to the VietQR card when PayOS link creation is unavailable.
- **feat(hq-saas-telemetry)** — `worker/src/routes/hq-saas.ts`, `src/pages/admin/HqSaasAdmin.tsx`, and `src/pages/admin/hq-saas-telemetry-panels.tsx` expose `rawStatus` (fixing unsuspend toggle via `rawStatus === 'suspended'`), 7-day activation funnel (`>=5` available products and `>=3` orders within days `0..7` of signup), `utmBreakdown`, tenant filters (`search`, `utm_source`, `utm_campaign`, `activated`), and `GET /api/hq/saas/audit-logs` while excluding `default`/`hq`/`*`.
- **feat(saas-lifecycle-cron)** — `runSaasLifecycleCron` (`worker/src/lib/saas-lifecycle-cron.ts`, wired in `worker/src/scheduled.ts`) expires `>=24h` stale `pending` rows in `tenant_invoices` and `saas_billing_transactions`, and dispatches retryable Telegram alerts (24h unactivated nudge, Trial D-3/D-1, Grace D-1) guarded by deterministic `saas_audit_logs.id` (`INSERT OR IGNORE`, deleting the claim on send failure so failed deliveries retry).
- **fix(audit-migrations-env)** — Fixed `audit_logs` CSV export inserts (`actor_role` inside `details` JSON) in `worker/src/routes/reports-handlers/export-handlers.ts` and `worker/src/routes/analytics-handlers/export-handlers.ts`; made `worker/scripts/apply-migrations.sh` fail fast (`break`) on first remote migration error; set `SAAS_PLATFORM_DOMAIN` and `FE_BASE_URL` in `worker/wrangler.toml` `[vars]` and updated the Worker URL in `README.md`.

### Runtime router and collection-validation security updates (2026-11-21)

- **fix(security-deps)** — Update Hono to 4.13.19 and Zod to 4.6.6 in the independent root/Worker dependency locks; preserve the Worker's exact Hono pin. Add actual-application authentication, tenant-boundary, encoded-path and global-header regressions, plus bounded validation tests that reject oversized collections before parsing invalid elements. Local dependency remediation only; no production deployment or exploitability claim.

### Order settlement, reconciliation & table occupancy guards (2026-11-20)

- **fix(order-settlement)** — Cash/COD orders cannot transition to `completed` until payment is persisted as paid; otherwise the request returns 409. Serving/fulfillment does not close the bill.
- **fix(reconciliation)** — `digital_payments` includes settled non-cash/COD orders only, grouped by the order's creation-date window in ICT (+07:00); payment-method breakdown and revenue remain order-based, not bank settlement-date statements.
- **fix(table-occupancy)** — Table release atomically checks tenant-scoped active orders, open sessions, and active same-day reservations. If eligibility cannot be verified because of schema/query errors, the table remains occupied.

### 💳 PayOS Reconciliation, DLQ Auto-Recovery & Customer Phone Auth Hardening (2026-10-29)

- **feat(payment-reconcile)** — Triển khai bộ đối soát thanh toán PayOS tự động và thủ công (`packages/domain/payment/commands/payos-provider-verify.ts`, `payos-reconcile-lease.ts`, `payos-reconcile.ts`, migration `20261029_02_payment_reconciliation_jobs.sql`). Xác minh chữ ký HMAC-SHA256 và đối chiếu `orderCode`, `amount`, `linkId`, `amountPaid`, `amountRemaining` trực tiếp với `GET /v2/payment-requests/{orderCode}` trước khi gọi `settlePayOS` (single-writer CAS).
- **feat(payment-cron-admin)** — Bổ sung cron driver `runPaymentReconciliation` (`worker/src/routes/cron-handlers/payment-reconcile.ts`) chạy mỗi 5 phút với D1 CAS lease 90s + exponential backoff, cùng endpoint quản trị `POST /api/admin/payments/:id/reconcile` (`worker/src/routes/payment-reconcile-handlers/manual-reconcile.ts`) và danh sách `reviews` trong `GET /api/admin/payments/stuck`.
- **fix(payment-attempt-recovery)** — Khi tạo lại link thanh toán (`packages/domain/payment/commands/payos-attempt.ts`, `payos-create-link.ts`), nếu giao dịch `pending` trước đó đã được thanh toán trên PayOS (`PAID`), hệ thống tự động đối soát tất toán và trả `409 ORDER_ALREADY_PAID` thay vì giữ trạng thái treo hoặc tạo link trùng.
- **fix(loyalty-phone-auth)** — Chặn cấp JWT khách hàng không xác thực trên `POST /api/loyalty/auth/phone` (`worker/src/tree/loyalty/phone-auth-handler.ts`) khi tài khoản đã `verified_at` hoặc môi trường `production` mà thiếu OTP hoặc `Authorization: Bearer`.

### 🍵 Digital Menu Hardening — Catalog Fail-Closed, Diacritic Search, Focus Trap & API Filtering (2026-10-29)

- **fix(menu-page)** — `MenuPage` (`src/pages/menu.tsx`, `src/components/menu/menu-catalog-unavailable-state.tsx`)
  không còn tự động thay bằng danh sách món mẫu khi API `/api/menu` trả catalog rỗng hoặc gặp
  lỗi mạng/D1. Giao diện hiển thị trạng thái lỗi/trống tường minh (`role="status"`,
  `aria-live="polite"`) kèm nút `Thử lại` (`refetch`), ngăn khách đặt nhầm món không có trong
  catalog thực tế.
- **fix(menu-search)** — Tìm kiếm món ở cả client (`src/components/stitch/use-stitch-menu-new.ts`)
  và Worker (`worker/src/routes/customer-menu.ts`) chuẩn hoá Unicode NFD, lược dấu kết hợp,
  chuyển `đ/Đ → d` và `trim()` khoảng trắng, giúp truy vấn không dấu (`"tra dao"`, `"da chanh"`,
  `"ca phe sua"`) khớp chính xác với tên và mô tả tiếng Việt có dấu.
- **fix(menu-a11y)** — `DrinkCustomizerModal` và hook `useDialogFocusTrap`
  (`src/components/menu/use-dialog-focus-trap.ts`) tự động chuyển focus vào phần tử tương tác
  đầu tiên khi mở, bẫy vòng lặp `Tab`/`Shift+Tab` theo đúng thứ tự DOM, đóng bằng `Escape` và
  hoàn trả focus về nút kích hoạt khi đóng; bổ sung `aria-pressed` cho các chip tuỳ chọn đường/đá.
- **feat(menu-api)** — `GET /api/menu` (`worker/src/routes/customer-menu.ts`) thực thi lọc theo
  `available`, `include_unavailable`, `search` và cắt trang `limit`/`offset`, đồng thời giữ
  `data.totalItems` và `pagination.total` phản ánh tổng số món khớp trước khi phân trang.
- **fix(cache-headers)** — `_headers` giới hạn `Cache-Control: public, max-age=31536000, immutable`
  cho `/menu/aura-drinks/*.webp` và `*.avif`, đồng thời đặt `public, max-age=0, must-revalidate`
  cho `collection.json` và `preview.html`.
- **chore(lint-deploy)** — Mở rộng `eslint.config.js` bao phủ `src/**/*.{ts,tsx}` và tách riêng
  kiểm tra SHA sau deploy trong `deploy-cloudflare.sh` theo cờ `--pages-only` / `--worker-only`
  (fail-closed khi lệch SHA).

### SOP — thang kỷ luật vi phạm: đóng 5 lỗ hổng quyền hạn (2026-10-25)

- **fix(sop-discipline)** — Nhân viên giờ tự giải trình được hồ sơ của mình:
  `GET /api/sop/mobile/violations/:id` và `POST /api/sop/mobile/violations/:id/appeal`.
  Endpoint appeal cũ nằm dưới `/api/sop/admin/*` nên chỉ owner/manager/admin gọi được —
  quyền giải trình trong SOP 09 §5 chỉ tồn tại trên giấy. Điểm kiểm soát là
  `violation.staffId === scope.actorId`: không ai giải trình hộ người khác, và hồ sơ
  khác tenant trả 404 (không tiết lộ id tồn tại).
- **fix(sop-discipline)** — `apply` không còn ghi đè mô tả vi phạm gốc. Trước đây
  note người áp dụng viết thẳng vào `description`, xoá bằng chứng hành vi — đúng phần
  owner cần đọc khi có appeal. Cột riêng `sanction_note` (migration
  `20261025_01_sop_violation_sanction_note.sql`); `description` chỉ người ghi viết.
- **fix(sop-discipline)** — Mức nghiêm trọng suy từ `category` phía server thay vì
  nhận từ body. Trước đây recorder gõ `assets_finance` + không tick serious là ra
  `written_warning` thay vì sa thải; giờ ba nhóm SOP 09 §2 (`assets_finance`, `secrets`,
  `stimulants`) bỏ qua thang bậc bất kể recorder muốn ghi thế nào. `SERIOUS_CATEGORIES`
  trước đó khai báo rồi không gọi.
- **fix(sop-discipline)** — `manager` apply `termination` trả **403** thay vì **409**.
  Cả hai đều là từ chối, nhưng chúng yêu cầu client làm hai việc khác nhau: 403 =
  quyền không bao giờ có (ẩn nút), 409 = bước này hợp lệ nhưng hồ sơ chưa tới (refresh).
  Gộp một mất khả năng phân biệt, và manager sẽ retry đơn sa thải mãi. Vì vậy role được
  kiểm tra **trước** state.
- **fix(sop-discipline)** — Ladder đếm đủ trạng thái. Bỏ qua `appealed` và `closed` khiến
  đóng hồ sơ lần 1 xong lần 2 lại ra `written_warning` — thang reset mỗi khi hồ sơ được
  đóng. Đóng hồ sơ là **kết thúc xử lý**, không xoá vi phạm: chỉ `recorded` (chưa xác nhận)
  là không đếm. Có test riêng cho ca này — đây là lỗ hổng duy nhất không test cũ nào bắt.

### ⚡ Menu Image Payload Optimization — AVIF + Width Variants (2026-10-24)

- **perf(menu-images)** — The 49 menu photographs shipped as 1200×900 masters totalling
  6.10 MiB, served to a card that renders ≈ 293 px wide (`xl:grid-cols-4` inside
  `max-w-7xl px-6`), so every card downloaded more than twice the pixels it displays.
  `scripts/build-menu-image-variants.mjs` now emits AVIF (quality 50) and WebP (quality 80)
  derivatives at 400/800/1200 px, and `StitchMenuNewMenuPhoto` picks one via
  `<picture>` with a `sizes` attribute mirroring the grid. Full menu first paint is
  **0.52 MiB, −91%**. AVIF is listed first because at equal perceptual quality it is
  roughly half the bytes of WebP, with the WebP derivative as the fallback.
- **fix(menu-images)** — Only the original masters are re-encoded. The 4 brand packshots
  were stored losslessly (WebP `VP8L`), so downsizing them is a first lossy generation and
  keeps their framing intact; the 49 illustrations already carry a lossy generation, so a
  second pass at the same size would only compound the loss. `scripts/optimize-brand-packshots.mjs`
  therefore matches on the `VP8L` header signature rather than a filename list.
- **feat(cache)** — `_headers` now gives `/menu/aura-drinks/*`
  `Cache-Control: public, max-age=31536000, immutable`. Without it the generated variants
  would have been re-validated on every visit, throwing away most of the saving. `immutable`
  is safe because the filenames carry the width and format, so republishing produces a new URL.
  No CSP change was needed: `img-src` governs sources, not image formats.
- **test(menu-images)** — Added `src/lib/__tests__/menu-image-budget.test.ts`, which walks the
  real directory and reads each variant's width out of its filename to enforce a per-width
  budget (40/90/160 KB), asserts a derivative exists for every master, and caps a full first
  paint at 768 KB. Rewrote `docs/05_TASKS/menu.md:82` — the old "average image size < 50KB"
  standard predates the photographs and names no width, so it could never be evaluated.

### 🥤 Beverage Customizer Simplification — Per-Category Options (2026-10-23)
- **feat(menu-options)** — Added `src/lib/menu-option-rules.ts`: maps menu category + serving tags to which customization groups an item can actually take (sweetness levels, ice levels, bar note). Keyed on `category` + `tags` rather than item id, because ids are not stable between the API rows and the offline fallback data (the yogurt group diverges: DB `yg001-yg004` vs fallback `yo001-yo004`). Unknown category falls back to the permissive plan so a new menu group degrades instead of silently stripping adjustable options.
- **fix(menu-customization)** — Added `yg004` (Yaourt hủ) to the ready-to-serve bypass list in `src/lib/menu-customization.ts`. The live catalog id was missing while the offline-only `yo004` was present, so the real yogurt cup was being asked for sugar and ice.
- **refactor(menu-modal)** — `DrinkCustomizerModal` now renders only the option groups the rule layer enabled for the item, reading its option lists from the rule layer, and numbers its sections consecutively from the groups that survive (no more "3. Mức đá" under "1. Độ ngọt" with a missing 2). Split into `DrinkOptionGroup.tsx`, `DrinkNotesSection.tsx`, and `DrinkModalHeader.tsx` to stay under the 200-line rule.
- **feat(menu-types)** — `MenuItemData` carries optional `tags?: string[]`, and `transformToStitchItem` forwards them; previously the tags were fetched and dropped.
- **fix(billing)** — Removed size and topping options from the customizer. Both promised surcharges the server never collected: server-authoritative pricing (`resolveServerProductPrice`) discards the client price whenever the product row exists in the DB, and an unrecognized modifier id hard-rejects the order with HTTP 400. The customer saw 34.000₫ and was charged 29.000₫. The modal price is now the menu price and is the price charged.
- **test(menu)** — Added `src/lib/__tests__/menu-option-rules.test.ts` (37 tests: the category matrix as an executable spec, bypass list, tag vetoes, graceful fallbacks) and `src/components/menu/__tests__/DrinkCustomizerModal.test.tsx` (18 tests: bypass, per-category groups, gapless numbering, flat pricing, payload shape — the confirm handler receives structured modifiers rather than a flattened string — and state reset when switching items).

### 🛠️ Modifier Admin UI — Catalog Management for Priced Variants (2026-10-23)

- **feat(admin-menu)** — Added a third tab, "Tùy chọn", to the menu admin page for managing
  `modifier_groups` and `modifier_choices`. The `/api/menu-modifiers` CRUD API had existed and
  been `staffAuth`-guarded since the original build with no front end at all, so priced
  variants could only be created by writing SQL against D1 directly — a second write path
  that bypassed staff authorization. The tab exposes group create/list/delete, choice create
  with an integer VND delta, and availability toggling.
- **refactor(admin-menu)** — Split the tab strip out of `ManageMenu.tsx` into
  `manage-menu-tab-bar.tsx` and the modifier state into `use-modifier-manager.ts` (mirrors
  the existing `use-category-manager.ts`: `apiFetch` + react-query), keeping both files under
  the 200-line budget.
- **feat(i18n)** — Added 18 `adminMenu.modifier*` keys to `src/locales/{vi,en}.json`.
  Note `public/locales/` is a stale byte-identical copy of the live pair that nothing loads
  (`src/lib/i18n.ts` imports `src/locales/` only) — the new keys went to the live pair.

**Deliberately out of scope:** choice edit/delete (the API exposes only GET and POST on
`/groups/:groupId/choices`, so a mis-priced choice still needs a direct DB write) and the
product↔group link editor (`POST`/`DELETE .../products/:pid/groups` exist but no surface
renders them). Linking is the blocker for actually charging a modifier — a modifier is
rejected unless its group is linked to the product (`modifier-validation.ts`) — so it is the
next piece of work, not an omission.


- **fix(staff-auth)** — Enforced PIN lockout (`pin_lockout:${deviceToken}`) on `POST /mobile/refresh` in `packages/domain/staff/commands/staff-auth.ts` (returning `429` when locked) and added `user:${payload.id}` + D1 `users` table fallback on `GET /mobile/me` in `worker/src/tree/auth/current-user.ts`.
- **fix(shifts)** — Added cross-midnight open-shift fallback (`WHERE staff_id = ? AND clock_out IS NULL ORDER BY clock_in DESC LIMIT 1`) with 24h cap on `POST /api/shifts/clock-out` in `packages/domain/shift/commands/shifts.ts`, mounted `reconciliationRoutes` (`/api/shifts/:id/reconcile`, `/api/shifts/:id/reconciliation`) in `worker/src/routes/features-router.ts`, and added `400` payload validation for `opening_float` and `denominations` in `packages/domain/shift/src/routes/reconciliation.ts`.
- **fix(kds)** — Normalized station ticket `order_item_id` to composite key `${orderId}:${itemId}` in `packages/domain/kitchen/commands/kitchen-station-tickets.ts` to prevent cross-order item readiness bleed; scoped `['kitchen', 'barista', 'chef']` RBAC strictly to `/api/admin/orders*` in `worker/src/routes/features-router.ts` while unifying KDS RBAC across `worker/src/index.ts`, `worker/src/routes/orders-unified.ts`, `worker/src/routes/staff-mobile.ts`, `packages/domain/kitchen/commands/kitchen-stations.ts`, and `packages/domain/kitchen/commands/kds-mobile.ts`; validated canonical statuses and updated `latest_order_ts` + `orders:latest_updated_at` in `AUTH_KV` on admin status mutations; and normalized `item.name` / `item.modifiers` in `src/hooks/use-kds.ts` SSE stream mapping.
- **fix(catalog-order-admin)** — Preserved underscore-prefixed product IDs (`prod_...`) during composite variant splitting in `packages/domain/catalog/policies/pricing-resolver.ts`; added `o.table_id` projection to `getAdminOrders` in `packages/domain/order/queries/admin-orders.ts`; multiplied top-products quantity by `row.order_count` in `packages/domain/order/queries/stats.ts`; and mapped `table_id` plus `served` and `completed` statuses in `src/pages/admin/Orders.tsx`.

### 📊 Fullstack Admin Operations — Revenue Analytics & Inventory Management (PR #70 — 2026-10-05)
- **feat(reports)** — Implemented missing grouped sales analytics endpoints in `worker/src/routes/reports-handlers/grouped-sales-handlers.ts`:
  - `GET /api/dashboard/overview?from=...&to=...`: Time-window aggregation with previous-period comparison (% change, AOV, order totals).
  - `GET /api/reports/sales-by-hour`: Hourly revenue distribution with 24-slot zero-filling (`00:00` to `23:00`).
  - `GET /api/reports/sales-by-day`: Grouped daily sales.
  - `GET /api/reports/sales-by-category`: Category breakdown.
  - `GET /api/reports/sales-by-payment`: Payment method breakdown (`payos`, `cash`, `sepay`, `card`).
- **feat(inventory)** — Built complete frontend Admin Inventory Subsystem (`/admin/inventory`) adhering strictly to `< 200 LOC` per file:
  - `inventory-types.ts`: TypeScript contracts for stock items, movements, suppliers, purchase orders, and AI forecast.
  - `Inventory.tsx`: Tabbed shell coordinator with React Query caching.
  - `Inventory-stats-cards.tsx`: 4 KPI metrics (total items, low stock, out of stock, estimated stock value).
  - `Inventory-ingredients-tab.tsx`: Searchable ingredients catalog with health chips and manual adjustment trigger.
  - `Inventory-movement-modal.tsx`: Stock adjustment dialog (In, Out, Adjust, Waste) hooked into D1 mutations.
  - `Inventory-movements-tab.tsx`: Stock movement history audit log table.
  - `Inventory-suppliers-tab.tsx`: Suppliers directory and purchase order management.
  - `Inventory-forecast-tab.tsx`: AI Edge run-rate forecasting, Days of Supply, and recommended safety stock reorders.
- **feat(navigation)** — Mounted route `/admin/inventory` in `src/routes/admin-routes.tsx` with role guard, added `Tồn kho` (`Inventory`) in `StitchAdminTerminalNew-constants.ts`, and updated bilingual localization in `vi.json` and `en.json`.
- **test(coverage)** — Added integration tests `worker/src/__tests__/integrations/admin-reports-revenue.test.ts` (5/5 PASS) and component tests `src/pages/admin/__tests__/Inventory.test.tsx` (4/4 PASS). Full suite: 397 test files / 3,640 tests PASS.

### 🌐 Zero-Defect Browser E2E Remediation & Runtime Stability (PR #69 — 2026-10-04)
- **fix(runtime)** — Fixed uncached `getSnapshot` in `src/pages/TableOrder-hooks.ts`, eliminating React 19 / Zustand v5 infinite render loop crashes.
- **fix(dev-server)** — Added Vite dev server mock handlers for `/api/vitals` and `/api/errors`, eliminating 404 beacon console errors.
- **fix(api-base)** — Centralized `API_BASE` resolution across client callers, deprecating stale `localhost:8787` references.
- **fix(resilience)** — Added `silent` fetch option and `AbortError` filter in `src/lib/api-client.ts` to suppress expected cancellation logs.
- **test(playwright)** — Hardened E2E Playwright test assertions across mobile SPA routes.

### ⚡ Phase 5: Autonomous Edge Operations & Dynamic Pricing (PR #68 — 2026-10-04)
- **feat(db)** — Applied DDL migration `20261004_03_autonomous_edge_ops.sql` adding `dynamic_pricing_rules`, `edge_telemetry_events`, and `zalo_oa_sessions` (78 synchronized tables).
- **feat(pricing)** — Implemented real-time dynamic pricing engine (`/api/pricing/dynamic/calculate` & `/rules`) supporting Happy Hour, weather surcharges, and inventory-clearance discounts.
- **feat(telemetry)** — Implemented edge telemetry watchdog (`/api/edge/telemetry/heartbeat`, `/anomalies`, `/metrics`) with error rate and p95 latency tracking.
- **feat(zalo)** — Implemented Zalo OA webhook challenge verification and barista concierge assistant endpoint (`/api/chat/assistant`).
- **test(e2e)** — Added integration suite `worker/src/__tests__/integrations/autonomous-edge-ops.test.ts` (15/15 PASS).

### 🤖 Phase 4: AI & Edge Automation (PR #67 — 2026-10-04)
- **feat(db)** — Applied DDL migration `20261004_02_ai_automation.sql` adding `ai_recommendations`, `inventory_forecasting`, `demand_forecasts`, and `chat_interactions` (75 synchronized tables).
- **feat(ai-recommendations)** — Implemented AI cross-sell recommendations engine (`/api/ai/recommendations`) with collaborative filtering and time-of-day affinity.
- **feat(forecasting)** — Implemented Edge AI stock run-rate projection and safety stock calculation (`/api/inventory/forecasting/run-rate`, `/safety-stock`).
- **feat(demand)** — Implemented 7-day sales and demand forecasting endpoint (`/api/analytics/demand-forecast`).
- **test(e2e)** — Added integration suite `worker/src/__tests__/integrations/ai-automation.test.ts` (14/14 PASS).

### 🏢 Phase 3: Multi-Tenant & Franchise Architecture (PR #66 — 2026-10-04)
- **feat(db)** — Applied DDL migration `20261004_01_multi_tenant_franchise.sql` adding row-level `tenant_id` partitioning across core domain tables (`orders`, `cafe_tables`, `inventory_items`, `reservations`) and created `tenants`, `franchise_locations`, and `royalty_settlements` tables (72 synchronized tables).
- **feat(franchise)** — Implemented franchise management endpoints (`/api/franchise/locations`, `/analytics`, `/royalty/calculate`).
- **test(e2e)** — Added integration suite `worker/src/__tests__/integrations/multi-tenant-franchise.test.ts` (8/8 PASS).

### 📱 Phase 2: Mobile App / PWA Enhancements & Offline Cart Sync (PR #65 — 2026-10-04)
- **feat(orders)** — Implemented backend offline order sync route `POST /api/orders/sync` with KV idempotency caching (`order:idempotency:offline:${localId}`) with 24h TTL.
- **feat(offline-db)** — Enhanced client `OfflineDB` (`src/lib/offline-db.ts`) to preserve `localId` on queued orders and filter out metadata/menu caches (`menu`, `_meta_categories`).
- **feat(stores)** — Reconciled `useOfflineSync` and `useOrderStore` with canonical `API_BASE` and automatic queue flushing upon network reconnection.
- **test(sync)** — Added dedicated test suites: `orders-sync.test.ts` (5/5 PASS) and `use-offline-sync.test.ts` (4/4 PASS).

### 🔒 Admin DB, Revenue Accounting & Inventory Isolation (PR #64 — 2026-10-03)
- **feat(inventory)** — Scoped domain inventory routes strictly under `/api/inventory/items` to eliminate root `/` route hijacking.
- **feat(orders)** — Selected `o.items`, `o.shipping_fee`, `o.discount` in `getAdminOrders` SQL query.
- **feat(revenue)** — Enforced revenue accounting invariant by excluding cancelled orders (`status != 'cancelled'`) from `orders_today` and `revenue_today`.
- **feat(sales-csv)** — Enforced Sales CSV UTF-8 BOM (`0xEF, 0xBB, 0xBF`) and bilingual headers in `/api/admin/sales/csv`.
- **feat(db)** — Applied consolidated DDL migration `20261003_02_admin_metrics_and_inventory.sql` to remote D1 `AURA_DB` (71 tables synchronized).
- **test(admin)** — Added dedicated integration test suite `admin-revenue-inventory.test.ts` (6/6 PASS).

### 🌐 Phase 1: 12 Pillars Ecosystem Integration (2026-10-03)

- **feat(db)** — Created DDL migration `worker/db/migrations/20261003_01_pillar_tables.sql` (and `.down.sql`) formalizing schema tables for `ti_order_bridge`, `ti_menu_cache`, `frigate_events`, and `wifi_sessions`.
- **feat(wifi)** — Implemented OpenWISP captive portal engine in `worker/src/tree/wifi/session.ts` and router `worker/src/routes/wifi.ts` (`GET /api/wifi/status`, `POST /api/wifi/login`, `POST /api/wifi/authorize`); captures guest phone numbers, sets 3600s TTL session, and tags customer CRM record with `source = 'wifi_portal'`.
- **feat(tastyigniter)** — Implemented bidirectional inbound webhook receiver `POST /api/integrations/tastyigniter/webhook` in `worker/src/tree/integrations/tastyigniter/webhook.ts` and `worker/src/routes/integrations/tastyigniter.ts`; maps TastyIgniter order status transitions to local order states.
- **feat(ha)** — Implemented Home Assistant IoT dining presence triggers (`customer_arrived`, `table_occupied`) in `worker/src/tree/homeassistant/presence.ts` and inbound webhook handler `POST /api/ha/webhook`.
- **feat(frigate)** — Implemented CCTV occupancy analytics endpoint `GET /api/integrations/frigate/occupancy` in `worker/src/tree/integrations/frigate/occupancy.ts` and `worker/src/routes/integrations/frigate.ts` with sliding 5-minute window person detection and hourly peak histograms.
- **feat(db-access)** — Standardized fallback binding accessor `(env.AURA_DB ?? env.DB)` across `tastyigniter/sync.ts`, `frigate/sync.ts`, `homeassistant/automations.ts`, and `homeassistant/devices.ts`.
- **test(e2e)** — Added comprehensive 12 Pillars integration test suite `worker/src/__tests__/integrations/pillars-e2e.test.ts` (22/22 passing tests covering ERPNext, Cal.com, OpenWISP, pretix, TastyIgniter, Xibo, Mautic, Home Assistant, Frigate, PayOS, Mixpost, and SMTP).
- **verify** — Complete test suite: 389 files / 3,579 tests PASS (0 failures); `npm run typecheck:all` = 0 errors; `npm run lint` = 0 errors.

### 🛡️ Backend Stabilization & Edge Resilience (2026-09-29)

- **feat(cors)** — Standardized dynamic origin resolution in `worker/src/middleware/cors.ts` with `Access-Control-Allow-Credentials: true` and `Vary: Origin`, preventing browser CORS network failures on credentialed error responses.
- **feat(payos)** — Unblocked guest table diners in `packages/domain/payment/commands/payos-create-link.ts`; supports camelCase and snake_case request DTOs without mandatory user auth.
- **feat(orders)** — Enforced table code validation on `order_type === 'dine_in'` orders in `packages/domain/order/commands/create-order.ts` and `worker/src/lib/validators/order.ts`, preventing orphan tickets on KDS.
- **feat(security)** — Added RBAC protection (`requireAuth(['owner', 'staff', 'manager'])`) to reservation management endpoints in `packages/domain/reservation/src/routes/reservations.ts`, safeguarding customer PII.
- **feat(security)** — Sanitized SQL `ORDER BY` clauses in `worker/src/routes/openapi-orders-handlers/order-read-handlers.ts` using column and direction allowlists.
- **feat(resilience)** — Implemented KV idempotency caching (120s TTL) in `packages/domain/order/commands/create-order.ts` returning `X-Cache: HIT` for duplicate taps.
- **feat(realtime)** — Implemented `Last-Event-ID` reconnection replay buffer for SSE order status stream in `worker/src/routes/orders-hono-handlers/query-handlers.ts`.
- **fix(db)** — Unified D1 database access via `getDatabase(c)` across loyalty, inventory, and promotions OpenAPI modules to avoid `c.env.DB is undefined` crashes.
- **fix(types)** — Resolved all TypeScript syntax and type errors in `worker/` (0 errors on `worker/tsconfig.json`); eliminated Vitest teardown leak in `worker/src/__tests__/tree/orders/admin-orders.test.ts`.
- **ci** — Added `typecheck:worker` and `typecheck:all` scripts in `package.json` and added `typecheck:worker` gate to `.github/workflows/ci.yml`.
- **verify** — Complete suite green: 388 files / 3,557 tests PASS, `npm run typecheck:all` = 0 errors, `npm run lint` = 0 errors, `npm run build` ok.

### 🧹 UI Re-Architecture Phase 6 — Legacy Migration & Dead Code Cleanup

- **remove(pages)** — Executed 5-point safe deletion checklist (0 routes, 0 imports, 0 dependencies, replacement exists, tests green). Removed 9 unreferenced legacy shims and dead prototypes:
  - `src/pages/AboutUs.tsx`: unrouted re-export shim (`/about` routes directly to canonical `OurStory`).
  - `src/pages/admin/AdminLayout.tsx`: deprecated layout shim (`admin-routes.tsx` directly renders `AdminShell`).
  - `src/pages/admin/AdminSidebar.tsx`: legacy sidebar replaced by `AdminShell` / `StitchAdminTerminalNew`.
  - `src/pages/admin/admin-sidebar-header.tsx`, `admin-sidebar-nav-item.tsx`, `admin-sidebar-nav-config.ts`: subcomponents of retired legacy sidebar.
  - `src/pages/mobile/offline-queue.tsx`: orphaned mobile prototype with zero imports and zero route declarations.
  - `src/pages/stitch/our-story/our-story-footer.tsx`: orphaned internal footer component (page uses canonical `LandingFooter`).
  - `src/pages/stitch/reservation-new/reservation-new-styles.tsx`: orphaned style wrapper with zero imports.
- **test(stitch)** — Updated `src/components/stitch/__tests__/StitchAdminTerminalNew.test.tsx` to include `TabletSmartphone` and `LayoutGrid` in `lucide-react` mock for complete Admin navigation coverage.
- **keep(stitch)** — Preserved `src/components/stitch/StitchAppLayout.tsx` as a backward-compatibility shim wrapping `CustomerShell`.
- **verify** — Complete suite green: 382 files / 3,519 tests PASS, `npx tsc --noEmit` = 0 errors, `npm run build` ok.
- **invariants** — No D1 schema, OpenAPI contract, customer-safe DTO projection, `calculateOrderSnapshot()` pricing, order snapshot, transition guard, or `resolveCustomerScope()` IDOR boundary was touched.

### 🧹 UI Re-Architecture Phase 4/5 — Migration Matrix Reconciliation

- **fix(plans)** — `plans/ui-rearchitecture/page-migration-matrix.md` Section 5C listed Phase 6 deletion candidates (`stitch/events-1`, `stitch/events-2`, `stitch/events`, `stitch/checkout`, `stitch/referral`) that a filesystem scan proved were already removed. The matrix was stale, not the tree; Section 5C now records each as `DELETED` with `absent from filesystem` evidence.
- **fix(plans)** — `src/pages/stitch/events-promotions-2/` confirmed live (routed at `/stitch/events-2` via `src/routes/stitch-routes.tsx`), so it is explicitly retained rather than swept up by the stale deletion list.
- **chore(state)** — No source files changed in this pass; `.ai/state/current.md` and `.ai/state/progress.md` updated. Gate re-verified: 375 files / 3,475 tests PASS, `tsc --noEmit` 0 errors.
- **invariants** — No D1 schema, OpenAPI contract, customer-safe DTO projection, `calculateOrderSnapshot()` pricing, order snapshot, transition guard, or `resolveCustomerScope()` IDOR boundary was touched.


### 🎨 UI Re-Architecture Phase 4/5 — Route Hygiene & Dead Prototype Removal

- **refactor(routes)** — Showcase route table pruned from 10 to 6 canonical `/stitch/*` entries. Removed `/stitch/referral-1`, `/stitch/events-1`, `/stitch/customer-account`, and `/stitch/loyalty`, each of which duplicated a canonical page (`/referral`, `/events`, `/account`, `/loyalty`) with hardcoded static fixtures.
- **fix(routes)** — `order-management` moved under `OpsShell` alongside `/kds`, `/tv-menu`, and `/pos/table/:tableId`, so the management terminal no longer renders customer chrome or the cart bar.
- **refactor(ops)** — `src/pages/mobile/mobile-layout.tsx` retired; navigation state moved out of component `useState` into router-owned boundaries in `src/routes/mobile-route-hosts.tsx`, making station-tablet refresh and deep links restore the correct tab.
- **remove(stitch)** — Deleted `src/pages/stitch/loyalty/` and `src/pages/stitch/mobile/`: static prototypes with zero route consumers and zero import sites, superseded by canonical `src/pages/loyalty.tsx` and `src/pages/mobile/*`. Retired their test file alongside.
- **keep(stitch)** — `src/pages/stitch/StitchBase.tsx` retained despite the migration matrix listing it as dead: 10+ active components consume `StitchShell` and `StitchNav` from it. Matrix corrected.
- **fix(gallery)** — `stitch-screen-gallery` screen registry repointed from stale prototype slugs to real canonical routes (`/about`, `/reviews`, `/admin/dashboard`, `/admin/login`, `/events`, `/order`, `/referral`, `/account`); unrouted legacy batch exports (`StitchLandingV2`, `StitchMenuV2`) marked `skipped`.
- **test** — Full suite green: 375 files / 3,475 tests passing (`tsc --noEmit` 0 errors, `npm run build` ok). The −2 test delta from the 376/3,477 baseline is exactly the retired `pages/__tests__/customer-account.test.tsx` suite for the deleted static mock — no assertion was weakened or skipped.
- **invariants** — No D1 schema, OpenAPI contract, customer-safe DTO projection, `calculateOrderSnapshot()` pricing, order snapshot, transition guard, or `resolveCustomerScope()` IDOR boundary was touched.

### 🎨 UI Re-Architecture Phase 3 — Deep-Import Shim Conversion

- **refactor(ui)** — Converted all 7 legacy UI primitives into re-export shims pointing at their MD3-backed adapters: `ui/button.tsx` → `ButtonAdapter`, `ui/card.tsx` → `CardAdapter` (`Card`/`CardHeader`/`CardBody`/`CardFooter`), `ui/badge.tsx` → `BadgeAdapter`, `ui/input.tsx` → `InputAdapter`, `ui/modal.tsx` → `ModalAdapter`, `ui/skeleton.tsx` → `SkeletonAdapter`, `ui/toast.tsx` → `ToastAdapter` (`useToast`/`ToastProvider`).
- **fix(ui)** — Closed the deep-import bypass: 212 import sites across 115 files reached legacy modules directly, skipping both the `src/components/ui/index.ts` barrel and the adapters. Converting the modules themselves (rather than the call sites) migrates every consumer in one step with zero edits at the point of use.
- **fix(ui/adapters)** — `ButtonAdapter` `destructive` variant rendered the primary container colour because no error mapping existed; it now resolves `var(--md-sys-color-error)` / `var(--md-sys-color-on-error)`.
- **fix(ui/adapters)** — `BadgeAdapter` rendered an `MD3Chip` `<button>`, which broke the legacy interactive/element expectations; it is now a `<span>` styled with MD3 shape/colour/typography tokens.
- **fix(md3)** — `md3-text-field` error/helper text now carries `role="alert"` when in the error state, so assistive tech announces validation failures.
- **test** — Primitive tests retargeted from legacy Tailwind class assertions to M3 semantic tokens (`bg-md-primary`, `border-md-outline`, `text-md-primary`, `var(--md-sys-color-error)`). Full suite green: 376 files / 3,480 tests passing, `tsc --noEmit` 0 errors, `npm run build` ok.

### 🛒 M4-C Order Pipeline — Server-Authoritative Cart Engine

- **feat(domain/order)** — `calculateOrderSnapshot()` evaluates prices server-side from client intent only (`menuItemId`, `quantity`, modifier choice IDs, `channel`). Client-supplied `price`, `subtotal`, `totalAmount`, `discountAmount` are discarded; unavailable items are rejected.
- **feat(domain/order)** — Layered transition guards: structural `canTransition(from, to)` for state-machine legality, then `canActorTransition(toActorRole(role), from, to)` for role authority. Actor roles bridge through `toActorRole()` against the customer/staff/kitchen/rider/manager/admin matrix.
- **feat(api/orders)** — OpenAPI 3.1 `OrderRoutes` registered in `worker/src/lib/openapi.ts`. `OrderCreateSchema` is intent-only; `CustomerOrderResponseSchema`/`CustomerOrderItemSchema` are positive zod allowlists, so internal kitchen notes, supplier fields and staff identifiers cannot reach a customer payload.
- **fix(api/orders)** — Closed an IDOR hole on `GET /api/orders/:id`: the read performed a bare `WHERE o.id = ?` with no ownership predicate, so any authenticated actor could read any order by id. All order reads now scope through `resolveCustomerScope()` — staff roles see everything, a `customer` token reaches only rows whose `customer_id` matches its own subject, and a non-staff actor with no resolvable owner matches nothing (`AND 1=0`, fail closed). Foreign orders surface as 404, not 403, so ids stay unenumerable.
- **fix(api/orders)** — `PATCH /api/orders/:id` and `POST /api/orders/:id/cancel` previously authenticated but did not authorize. Both now enforce the same ownership scope and the dual-gate ordering (400 for illegal transitions, 403 for insufficient role), matching the canonical `updateOrder` command.
- **fix(api/orders)** — The route-level `requireAuth` gate excluded `customer`, which made every order route staff-only and left the ownership scoping unreachable. Guest sessions can now authenticate with their own token.
- **test** — Acceptance suites in `worker/src/__tests__/routes/openapi-orders.test.ts`: IDOR prevention (customer listing is scoped to its own row; `formatCustomerOrder` omits `customer_id`/`customerId`), price-tampering rejection at both line and order level, and machine-readable transition-validity checks across all `OrderStatusEnum` values. Full suite green: 375 files / 3,464 tests passing, `tsc --noEmit` 0 errors.

### 🔧 M5 CRM / Growth — Campaign Engine (Phase 05)

- **feat(domain/crm)** — Added 4 new command files in `packages/domain/crm/commands/campaign/`:
  - `types.ts` — shared `CampaignTrigger`, `CampaignChannel`, `CampaignCustomer`, `CampaignMessage`, `CampaignResult`, `CampaignLogRow`, `CampaignConfig`.
  - `templates.ts` — pure `renderTemplate(trigger, params?)` → `{ subject, sms, html }`. Bilingual (VN + EN) for all 5 triggers. Exhaustive switch throws on unknown trigger. `safeName` defaults to `'bạn'`, `formatCurrency` uses vi-VN locale.
  - `dedup.ts` — `deduplicate(db, customerId, trigger, sinceDays)` → boolean (true = skip send). `logSend(db, result)` — INSERT into `campaign_logs` with generated ID.
  - `detect.ts` — 5 trigger detectors: `detectWelcomeCandidates` (24h new), `detectBirthdayCandidates` (month match, once/year), `detectWinbackCandidates` (30d inactive), `detectPostVisitCandidates` (24-48h after completed order), `detectCashbackExpiry` (7 days before expires). Plus `markExpiryNotified(db, ids[])` batch UPDATE.
- **refactor(tree/campaigns)** — `cron-handler.ts` migrated from local `./campaign-engine`, `./templates`, `./triggers/*` to `@aura/domain-crm` barrel exports. Channel senders (sms/email/zalo) remain in `worker/src/tree/campaigns/channels/` (integration layer).
- **refactor(routes)** — `routes/campaigns.ts` now imports `CampaignTrigger`, `CampaignChannel`, `CampaignConfig` types from `@aura/domain-crm` instead of local re-declaration.
- **feat(schema)** — Added `campaign_configs` + `campaign_logs` tables to `worker/schema.sql` with indexes on `(customer_id, trigger)` and `sent_at`.
- **test** — `tests/crm-campaign.test.ts` (17 tests: template rendering × 5, dedup × 3, logSend × 2, detectors × 7). Full suite green: 369 files / 3374 tests.

### 🔧 M5 CRM / Growth — Referral (Phase 04)

- **feat(domain/crm)** — Added `referral-policy.ts` + `referral.ts` in `packages/domain/crm/commands/`:
  - `referral-policy.ts` — pure `resolveReferralPolicy(kv?)` → `ReferralPolicy`. Defaults: `{ bonusType: 'cashback', pointsReferrer: 100, pointsReferee: 50, cashbackReferrerVnd: 10000, cashbackRefereeVnd: 5000, minOrderVnd: 20000 }`. KV overlay (`referral:policy`) merges partial over defaults. Invalid JSON → fallback to defaults.
  - `referral.ts` — `getOrCreateReferralCode(db, customerId)` (6-char uppercase, unique), `getReferralCode(db, customerId)`, `redeemReferral(db, code, refereeId)` (validates code + self-referral + duplicate pending → creates pending `ReferralRow`), `rewardReferralOnFirstOrder(db, refereeId, orderId, amount, policy?)` (points mode: customers + loyalty_point_logs; cashback mode: batch cashback_wallets + cashback_transactions + loyalty_audit_log), `reverseReferralCashback(db, referralId)` (batch debit wallet + reversal audit), `getReferralStatus(db, customerId)` (code + counts + cashback earned). Idempotent: one reward per (referrer, referee) via `referral.status` check.
- **feat(routes)** — Added 2 endpoints on `crmRouter` in `worker/src/routes/crm.ts`:
  - `GET /api/crm/customers/:id/referral` — get/create referral code + status. Auth: owner, staff, or self.
  - `POST /api/crm/customers/:id/referral/redeem` — body `{ code }`. Auth: self only. Returns `{ success, data: ReferralResult }` or 400 with `reason`.
- **refactor(domain/crm)** — `place-order.ts` now triggers `rewardReferralOnFirstOrder` after loyalty accrual (non-blocking). Uses KV-tunable policy.
- **refactor(tree/loyalty)** — `phone-auth-handler.ts` migrated from legacy `routes/referrals.applyReferralForNewCustomer` to `redeemReferral` from `@aura/domain-crm`.
- **test** — `tests/crm-referral.test.ts` (18 tests: resolveReferralPolicy × 4, redeemReferral × 4, rewardReferralOnFirstOrder × 4, reverseReferralCashback × 2, getReferralStatus × 2, getOrCreateReferralCode × 2). Full suite green: 368 files / 3357 tests.

### 🔧 M5 CRM / Growth — Segments (Phase 03)

- **feat(domain/crm)** — Added `segments.ts` in `packages/domain/crm/commands/`:
  - `DEFAULT_SEGMENTS` — 5 declarative definitions: `new_first_week`, `regular`, `regular_high_value`, `lapsing_30d`, `dormant_60d`. Each has `key`, `labelVi`, `labelEn`, `description`, optional `highValueThresholdVnd`.
  - `loadSegmentDefinitions(kv?)` — KV override (`crm:segments`) replaces defaults entirely (no merge). Shape guard validates entries; bad JSON/missing key → defaults.
  - `scanCustomers(db)` — LEFT JOIN orders + GROUP BY customer → `{ id, name, phone, tier, lifetime_points, last_order_at }`.
  - `buildSegment(db, key, kv?, opts?, now?)` — evaluates predicate per customer, returns `{ key, labelVi, labelEn, description, count, customers[] }`. `limit=0` returns all matches.
  - `listSegments(db, kv?, now?)` — all definitions with counts (no member list).
  - `classify(row, policy, now)` — wraps `computeFrequencyBand` with dormant fallback for null `last_order_at`.
- **feat(routes)** — Added 2 endpoints on `crmRouter` in `worker/src/routes/crm.ts`:
  - `GET /segments` — list all segment definitions with counts. Auth: `requireAuth(['owner', 'staff'])`.
  - `GET /segments/:key/customers?limit&offset` — paginated member list. Auth: same. `limit=0` returns all.
- **test** — `tests/crm-segments.test.ts` (19 tests: classification × 8, pagination × 4, KV override × 5, listSegments × 2). Full suite green: 367 files / 3339 tests.

### 🔧 M5 CRM / Growth — Customer Intelligence (Phase 02)

- **feat(domain/crm)** — Added 3 new commands in `packages/domain/crm/commands/`:
  - `frequency-band.ts` — pure `computeFrequencyBand(summary, policy, now?)` → `'new' | 'regular' | 'lapsing' | 'dormant' | 'resurrected'`. KV-tunable via `crm:band_policy` (defaults: new 30d, regular 60d, dormant 120d, resurrect window 30d). `resolveBandPolicy(kv)` merges override over defaults.
  - `preferences.ts` — pure `extractPreferences(orders[])` → `{ favouriteCategories, favouriteItems, avgOrderCents, preferredChannel, orderCount, totalSpentCents }`. Defensive `parseOrderItems` skips malformed JSON. Categories + items capped at top 5 by frequency.
  - `customer-360.ts` — `getCustomer360(db, customerId, kv?, opts?)` composes account + tier + band + preferences + recent events (default 5) into unified owner/staff read model. Partial-but-typed fallbacks: read failure in any lens returns empty data, not an exception. Parallel D1 reads. Tier display normalizes legacy `'member'` → `'bronze'`.
- **feat(routes)** — Added `GET /api/crm/customers/:id/360` on `crmRouter`. Auth: `requireAuth(['owner', 'staff'])`. Query: `?eventLimit=`. Returns `{ success, data: Customer360 }`.
- **test** — `tests/crm-intelligence.test.ts` (14 tests: banding boundaries × 6, preference parsing × 5, 360 composition × 3). Full suite green: 366 files / 3320 tests.

### 🔧 M5 CRM / Growth — Loyalty Domain (Phase 01)

- **feat(domain/crm)** — Added 4 pure, Hono-free commands in `packages/domain/crm/commands/`:
  - `loyalty-policy.ts` — `loadPolicy(db, kv?)` reads `loyalty_tiers` + active `bonus_campaigns` + KV overrides. Returns `{ tiers, defaultRate, campaignMultiplier }`.
  - `compute-tier.ts` — pure `computeTier(lifetimePoints, currentTierName, policy)` → `{ tierName, lifetimePoints, nextTier, pointsToNext }`. Uses `loyalty_tiers.min_points` thresholds (Bronze 0 / Silver 50 / Gold 200 / Platinum 500). No D1 dependency.
  - `accrual.ts` — `applyAccrual(db, policy, { customerId, orderId, orderTotalVnd })` writes `loyalty_point_logs`, updates `customers.loyalty_points` + `lifetime_points`, recalculates tier, emits tier_upgrade/downgrade to `loyalty_audit_log`. Idempotent: skips when `loyalty_point_logs` already has `reason='order'` for the order.
  - `refund-reversal.ts` — `reverseAccrual(db, policy, { customerId, orderId, refundAmountVnd })` writes negative `points_change`, decrements both points columns, recalculates tier if dropped below threshold.
- **refactor(domain/crm)** — `get-customer-account.ts` now uses `computeTier` instead of inline nextTier query. Behavior byte-identical.
- **refactor(domain/order)** — `loyalty-trigger.ts` delegates to `applyAccrual` directly. Idempotency guard on `cashback_transactions WHERE order_id AND type='earn'`. Min order threshold 20,000 VND.
- **refactor(routes)** — `worker/src/routes/refunds.ts` migrated to `loadPolicy` + `reverseAccrual`. `worker/src/routes/loyalty.ts` re-exports the 3 domain commands.
- **cleanup** — Deleted legacy `worker/src/tree/loyalty/process-order.ts` (278 lines) and 3 obsolete test files that referenced it.
- **Invariants preserved**: tier thresholds 0/50/200/500 `min_points` (NOT `min_spent_vnd`), 1pt/10k VND × tier multiplier, cashback rates 3/5/7/10%, multipliers 1.0/1.1/1.3/1.5, earn cap 50k/tx, wallet cap 50% of bill, proportional refund reversal.
- **test** — Full suite green: 365 files / 3306 tests. Legacy `process-order.ts` zero imports remain.

### 🔧 M4 AURA Online — Pickup / Delivery Fulfillment (Option D)

- **feat(domain/crm)** — Added `getFulfillment(db, orderId, viewerCustomerId?, kv?)` and `listPickupPoints(kv?)` in `packages/domain/crm/commands/get-fulfillment.ts`. Pure function, Hono-free. Computes ETA from prep baseline (8 min) + 3 min per pending order ahead in queue. Terminal states (`served`, `picked_up`, `cancelled`, `rejected`) return `etaAt: null`, `etaMinutes: 0`, no pickup point. Customer-scoped: a customer may only read their own fulfillment; staff/owner see any. Pickup point resolved from `fulfillment:pickup_point` KV config with static `DEFAULT_PICKUP_POINT` fallback (malformed JSON also falls back). Exported via barrel.
- **feat(routes)** — Added two endpoints on `crmRouter` in `worker/src/routes/crm.ts`:
  - `GET /fulfillment/locations` — public pickup-point list (no auth; customer needs location before ordering).
  - `GET /orders/:id/fulfillment` — auth: `requireAuth(['customer', 'staff', 'owner'])`. Returns `{ orderId, status, channel, etaAt, etaMinutes, pickupPoint, queueDepth }`. 404 for unknown order, 403 for customer reading another's order, 500 for D1 failure.
- **test** — `tests/crm-fulfillment.test.ts` (11 tests: default pickup point, KV-configured pickup point, public access, pending pickup with ETA + queue depth + pickup point, terminal order null ETA + no pickup point, unknown order 404, customer cross-read 403, staff override, delivery channel no pickup point, 401 no auth, malformed JSON fallback). Full suite green: 367 files / 3345 tests.

### 🔧 M4 AURA Online — Online Order (Option C)

- **feat(domain/crm)** — Added `placeOrder(db, input)` in `packages/domain/crm/commands/place-order.ts`. Pure function, Hono-free. Reads each item's price from `menu_items` server-side (customer cannot inject price). Validates channel (`pickup`|`delivery`), item existence, availability, quantity. Inserts into `orders` with `status: 'pending'`. Exported via barrel alongside `VALID_CHANNELS`.
- **feat(routes)** — Added `POST /orders` on `crmRouter` in `worker/src/routes/crm.ts`. Auth: `requireAuth(['customer', 'staff', 'owner'])`. Customer role uses own `id`; staff/owner must pass `customerId` + `customerPhone`. Validates body (channel, items, customerPhone). Returns 201 with `{ orderId, status, channel, totalCents, items }`; 400 for invalid input; 401/403 for auth.
- **test** — `tests/crm-online-order.test.ts` (11 tests: customer pickup order, staff on-behalf delivery, unavailable item rejection, unknown item rejection, empty items, invalid channel, missing customerPhone, invalid quantity, 401 no auth, 403 disallowed role, per-item note preservation). Full CRM/M4 suite green: 37 tests.

### 🔧 M4 AURA Online — Public Digital Menu (Option B)

- **feat(domain/catalog)** — Added `getCustomerMenu(db, opts)` in `packages/domain/catalog/commands/get-customer-menu.ts`. Queries `menu_items`, groups by `category`, strips internal fields (`cost`, `sku`, `supplier`), exposes `priceCents`, `imageUrl`, `tags`, `available`. Honors availability policy via `toAvailabilityFilter`. Non-blocking — returns empty categories on failure.
- **feat(routes)** — Added `GET /menu` on `crmRouter` (public, no auth). Query params: `?category=&include_unavailable=true`. Customer-facing menu for online ordering surface.
- **test** — `tests/crm-customer-menu.test.ts` (7 tests: category aggregation, default availability filter, include_unavailable, category query, field stripping, D1 failure fallback, public access). Full CRM suite green: 26 tests.

### 🔧 M4 AURA Online — Customer Self-Service Account (Option A)

- **feat(domain/crm)** — Added `getCustomerAccount(db, customerId, opts)` in `packages/domain/crm/commands/get-customer-account.ts`. Parallel D1 reads across `customers`, `orders`, `consents`, `loyalty_tiers`. Returns `{ customerId, name, phone, email, tier, points, lifetimePoints, nextTier, recentOrders, consents }`. Partial-but-typed fallbacks so read failures never break the customer journey. Exported via barrel.
- **feat(domain/crm)** — Added `updateConsent(db, update)` in `packages/domain/crm/commands/update-consent.ts`. Append-only INSERT (never UPDATE) — each change writes a new row to `consents`, latest row per `(customer_id, purpose)` is current state. Validates purpose against `['marketing','order','analytics','referral','loyalty']`, returns `{ ok: true, consent } | { ok: false, error, code }`. Tracks `actorId`, `actorRole`, `source`, `policyVersion`.
- **feat(routes)** — Added M4 endpoints in `worker/src/routes/crm.ts`:
  - `GET /account/me` — returns authenticated customer's account view (role: customer | staff | owner).
  - `PATCH /account/consent` — body `{ purpose, granted, policyVersion?, customerId? }`. Customer can only update own; staff/owner can update any (pass `customerId`). Returns 400 for invalid purpose / missing fields, 401 without auth.
  - `GET /consent-purposes` — public list of valid purposes for UI dropdowns.
- **test** — `tests/crm-account.test.ts` (10 tests: account aggregation with tier calc, empty account for unknown customer, 401 without auth, 403 disallowed role, consent grant, consent revoke (staff-on-customer), 400 invalid purpose, 400 missing fields, 401 no auth on PATCH, public consent-purposes list).
- **docs** — Updated `.ai/specs/phase-map.md` (M4 IN PROGRESS — Option A Customer Account).

### 🔧 M1 Customer Events Read-Model (Option A) — CRM Timeline API

- **feat(domain/crm)** — Added pure `aggregateEvents(db, customerId, options)` in `packages/domain/crm/commands/aggregate-events.ts`. Parallel D1 reads across `customer_identities`, `consents`, `visits`, `orders`, `loyalty_point_logs`. Returns `{ customerId, events, total }` sorted descending by timestamp. Failures swallowed (non-blocking — read failure never breaks staff/owner surface). Exported via barrel.
- **feat(routes)** — Added `worker/src/routes/crm.ts` with Hono router: `GET /customers/:id/events` (timeline feed, `?limit` query) and `GET /customers/:id/profile` (recent activity summary). Both protected by `requireAuth(['owner', 'staff'])`. Mounted at `/api/crm` in `worker/src/index.ts`.
- **test** — `tests/crm-events.test.ts` (9 tests: empty state, identity aggregation, descending sort, limit trim, payload JSON parse, consent revoke type, mixed-source aggregation, 401 without auth, 401 invalid token). Full suite green: 363 files / 3306 tests passing.
- **docs** — Updated `.ai/specs/phase-map.md` (M1 IN PROGRESS, CRM lookup step marked done).

### 🔧 M3 Phase 05 — Canonical KDS Consolidation & Owner Dashboard v1

- **feat(domain/kitchen)** — Added pure `station-policy.ts` (`buildCategoryStationIndex`, `buildIndexFromDbRows`, `parseOrderItems`, `routeItemToStation`, `groupItemsByStation`, `filterItemsForStation`) with zero Hono/worker imports for direct vitest unit testing. Barrel-exported from `packages/domain/kitchen/index.ts`.
- **feat(kitchen-stations)** — Replaced the `GET /:id/tickets` KDS subquery (which could surface an order across multiple station views) with a policy-driven loop: fetch all active orders once, then `filterItemsForStation` keeps only the items matching the requested station. Each item now appears in exactly one station view.
- **feat(reports)** — Added `GET /api/reconciliation` daily reconciliation endpoint that LEFT JOINs `shifts` with `shift_reconciliations`, sums cash payments from `orders`, cash payouts from `expenses`, and aggregates per payment method. Returns per-shift rows (`opening_float`, `cash_payments`, `cash_payouts`, `expected_cash`, `actual_cash`, `variance`, `status`, `denominated`) plus `payment_methods`, `category_breakdown`, and totals (`revenue`, `cash_expected`, `cash_actual`, `cash_variance`, `digital_payments`, `order_count`).
- **test** — `station-policy.test.ts` (14 tests: parse/index/route/group/filter), `reconciliation.test.ts` (4 tests: 200 shape, digital payments, shift fields, totals). Full suite green: 362 files / 3297 tests passing. tsc delta +16 (1317→1333), all within legacy TS2307/TS2339/TS2345 band, 0 new error classes.
- **docs** — Updated `docs/12_CHANGELOG.md`, `.ai/specs/phase-map.md`, and `plans/2026-09-14-m3-cafe-independent-operation/journal.md`. **M3 milestone complete.**

### 🔧 M2 Staff & Shift Exemplar (D10) — Extract + Migrate + Delete

- **feat(domain/staff)** — Extracted staff domain into `packages/domain/staff/` (auth/crypto, auth/pin, model/staff-types, policies/roles, routes/staff-auth, routes/staff-tips, barrel index). Implemented edge Web Crypto PBKDF2 PIN authentication (`crypto.subtle`, 100,000 iterations, 8-byte salt, zero Node.js `crypto` dependencies). Extracted bilingual RBAC policy engine (`STAFF_ROLES`, `ROLE_LABELS` in `vi`/`en`, `ROLE_PERMISSIONS`, `hasPermission`, `visibleRolesFor`). Extracted staff tips attribution reporting (`/report`, `/summary`, `/orders`) and device management.
- **feat(domain/shift)** — Extracted shift domain into `packages/domain/shift/` (model/shift-types, routes/shifts, barrel index). Extracted attendance tracking endpoints (`POST /clock-in`, `POST /clock-out`, `GET /`) enforcing single active shift per staff member per calendar day and worked hours computation.
- **refactor(M2)** — Migrated all callers directly to `@aura/domain-staff` and `@aura/domain-shift`: `worker/src/index.ts`, `worker/src/middleware/staff-auth.ts`, `worker/src/__tests__/lib/staff-roles.test.ts`, `worker/src/__tests__/routes/staff-auth-mobile.test.ts`, `tests/shifts.test.ts`.
- **refactor(M2)** — Deleted legacy worker files without temporary shims: `worker/src/routes/staff-auth.ts`, `worker/src/routes/staff-tips.ts`, `worker/src/routes/shifts.ts`, `worker/src/lib/staff-roles.ts`.
- **build** — Wired `@aura/domain-staff` + `@aura/domain-shift` paths in `worker/tsconfig.json`, root `tsconfig.json`, and `vitest.config.ts`.
- **test** — Full suite green: 358 test files / 3270 tests passing. tsc delta within established M1/M2 band (1317 errors, all TS2307/TS6059/TS2305/TS2554, 0 new error classes).
- See: `plans/2026-09-14-m2-staff-shift-exemplar/`. M2 Milestone complete.

### 🔧 M2 Tables Exemplar (D10) — Extract + Migrate + Delete

- **feat(domain/table)** — Extracted `tablesRouter` (GET list + by-id, PATCH occupy/release/status) and `qrRouter` (GET /:slug → PNG, signature-gated) into `packages/domain/table/` (commands/ + policies/ + barrel). Status policy extracted as `policies/status.ts` with `TABLE_STATUS_TRANSITIONS` + `canTransitionTo` (v1 permissive — all 4 statuses legal targets).
- **refactor(M2)** — Migrated every caller off `worker/src/routes/tables.ts` onto direct `@aura/domain-table` imports: `worker/src/index.ts`, `worker/src/routes/admin-qr.ts`, `worker/src/tree/qr/generator.ts`, `worker/src/__tests__/routes/{tables,debug-wrong-sig,debug-patch}.test.ts`, `tests/tables.test.ts` (6 files).
- **refactor(M2)** — Deleted `worker/src/routes/tables.ts` shim and its `.bak` artifact. Canonical copies live in `packages/domain/table/`.
- **build** — Wired `@aura/domain-table` + `@aura/domain-table/*` aliases in `worker/tsconfig.json`, root `tsconfig.json`, `vitest.config.ts`.
- **test** — Full suite green: 360 files / 3274 tests. tsc delta all new errors match the established M1/M2 band (TS2307 + TS6059 + relocated TS2305/TS2554 `openapi`/`2-3 args`) — identical to what catalog/order/payment/kitchen already ship with. 0 new error classes introduced.
- Scope: `worker/src/routes/tables.ts` only. Status-enum conflict avoided (out-of-scope: `schemas/tables.ts`, `openapi-tables.ts`, `tables-mobile.ts`, `table-sessions.ts`, `tree/qr/generator.ts`, `tree/qr/signer.ts`). Money-table safety: zero DDL, SQL strings byte-identical, HTTP shape unchanged.
- See: `plans/2026-09-14-m2-tables-exemplar/`.

### 🔧 M2 Catalog Domain Exemplar (D10) — Extract + Migrate + Delete

- **feat(domain/catalog)** — Extracted products / menu / categories / menu-modifiers routes + schemas into `packages/domain/catalog/` (commands/ queries/ model/ schemas/ barrel). Pricing + availability policies split into `policies/pricing.ts` + `policies/availability.ts` per D10 spec. Old route files become re-export shims (kept live during migration window).
- **refactor(M2)** — Migrated every caller off shim paths onto direct `@aura/domain-catalog` imports: `worker/src/index.ts`, `worker/src/lib/openapi.ts`, `openapi-categories.ts`, `openapi-products.ts`, `worker/src/__tests__/tree/menu-modifiers/`, `worker/src/__tests__/routes/{categories,menu}.test.ts`, `tests/{products,menu,categories}.test.ts` (9 files total). 3 call sites were dynamic imports repointed to the barrel.
- **refactor(M2)** — Deleted all shims: 4 route shims (`products.ts`, `categories.ts`, `menu.ts`, `menu-modifiers.ts`) + 2 schema shims (`schemas/products.ts`, `schemas/categories.ts`). Canonical copies live in `packages/domain/catalog/`.
- **build** — Wired `@aura/domain-catalog` + `@aura/domain-catalog/*` aliases in `worker/tsconfig.json`, root `tsconfig.json`, `vitest.config.ts`.
- **fix(test)** — Added `import '@hono/zod-openapi'` preload to `src/test-setup.ts` so the root zod instance gets patched before test-schema modules load. Without this, dual-zod (root `node_modules/zod` vs `worker/node_modules/zod`, two separate module instances) causes `z.coerce.number().openapi is not a function` across 42 catalog tests — the patch side-effect from `@hono/zod-openapi` was mutating only the worker copy.
- **test** — Full suite green: 360 files / 3274 tests. tsc delta +24 (552→576), all new errors match the established M1 band (TS2307 `worker/src/...` unresolvable from package, TS6059 `not under rootDir`, relocated TS2305/TS2554 `openapi`/`2-3 args`) — identical error classes already present for `packages/domain/{order,payment,kitchen}` in baseline.
- See: `plans/2026-09-14-m2-catalog-exemplar/`. Money-table safety: zero DDL, no contract change, menu payload shape identical.

### 🔧 M2 Shim Caller Migration — Order / Payment / Kitchen

- **refactor(M2)** — Migrated every caller off shim route paths onto direct `@aura/domain-order` / `@aura/domain-payment` / `@aura/domain-kitchen` imports: `index.ts`, `orders-hono.ts`, `cron-admin.ts`, `webhooks.ts`, `tests/*`, `worker/src/__tests__/*` (17 test files).
- **refactor(M2)** — Deleted all shims: 6 route shims (`payments.ts`, `payments/momo-create.ts`, `payments-nowpayments.ts`, `kds-mobile.ts`, `kds-stream.ts`, `kitchen-stations.ts`), `routes/orders.ts` domain shim, and the entire `worker/src/tree/orders/` directory (14 files). Canonical copies live in `packages/domain/*` (drift-verified zero before deletion).
- **fix(domain/order)** — 12 broken dynamic imports in `create-order.ts` / `update-order.ts` / `loyalty-trigger.ts` had tree-relative `await import()` paths that never resolved from the domain location — repointed to `worker/src/...` alias paths.
- **test** — Repointed dead `vi.mock` paths (telegram ×2, loyalty-trigger ×1) to domain package locations so mocks keep firing after tree deletion.
- **test** — Full suite green: 360 files / 3274 tests. tsc delta −1 vs baseline (1240→1239), all within known legacy TS2307/TS6059 band.
- Commit: `fcce027`. Money-table safety: zero DDL, no contract change.

### 🔧 M1 Monorepo Domain Extraction — Payment + Kitchen (Batch 6)

- **feat(domain/payment)** — Extracted PayOS create-link, MoMo create, NowPayments IPN to `packages/domain/payment/` (commands/ + barrel). Old routes (`worker/src/routes/payments.ts`, `payments/momo-create.ts`, `payments-nowpayments.ts`) become re-export shims — old paths stay live until M2 migrates callers.
- **feat(domain/kitchen)** — Extracted KDS mobile handlers, KDS SSE stream, kitchen-stations router to `packages/domain/kitchen/`. Old routes (`kds-mobile.ts`, `kds-stream.ts`, `kitchen-stations.ts`) become re-export shims.
- **build** — Wired `@aura/domain-payment` + `@aura/domain-kitchen` aliases across root tsconfig, worker tsconfig, vite, vitest. Added `worker/src` alias to vite/vitest (needed when shims are runtime-consumed by `worker/src/index.ts`, unlike test-only order shim).
- **test** — Full suite green: 360 files / 3274 tests (payment 16, kitchen 14 included).
- Commits: `c1db222` (order), `9027d21` (payment + kitchen).
- Money-table safety: zero DDL, pure code-move — `payments`/`subscription_invoices` schemas untouched.

### 🔧 M1 D1 Hygiene — Orphan-Table Retirement + D7 Spec Reconciliation

- **feat(db)** — Migration `20260913_02_retire_orphan_tables` (+down): dropped 9 verified-empty orphan tables from prod D1 — `users_legacy`, `checkin_log`, `odoo_*` (6 tables), `erpnext_invoices`. 0 data rows, zero code consumers (verified via live sqlite_master + row counts + repo-wide grep pre-drop). DDL preserved verbatim in down-migration; live data untouched (orders 89, payments 14, users 6, customers 20).
- **fix(db)** — Rewrote `20260824_04_users_recreate`: `ALTER TABLE users RENAME TO users_legacy` → `DROP TABLE IF EXISTS users_legacy`. The old rename resurrected `users_legacy` on fresh bootstraps by renaming the canonical `users` table away (review finding H1).
- **docs(specs)** — D7 closed as RESOLVED-NOT-NEEDED: migrations 006/013 were recreate+rename (no `_new` duplicates ever existed in prod); subscription family never provisioned. Corrected: migration-matrix (MERGE rows closed), phase-map M1 items 2/4/5 marked done/closed, DOMAIN_MAP §1/§5, CURRENT_STATE P4, migrations README remote-only list + retired section.

### 🔧 M1 Customer Domain — Identity, Consent, Visits, Order-Link Capture

- **feat(domain/customer)** — Added `worker/src/tree/customer/`: identify-customer, record-consent, record-visit, link-order + helpers. Zero-based customer DB per v4 §6 — AURA earns customer relationships transaction-by-transaction; no Viva Star migration.
- **feat(domain)** — D1 migration `0005_customer_identity_consent_events_visits` (+down): customers identity/consent columns, customer_events, customer_visits tables.
- **feat(orders)** — create-order/update-order capture customer identity events on golden-loop spine (CustomerCreated / CustomerIdentified / ConsentGiven).
- **test** — 299-line customer-domain suite (worker).
- See: `plans/2026-09-13-m1-customer-domain/`

### 🔧 M1 i18n Glossary Consolidation (D9)

- **fix(i18n)** — vi `nav.referral` + `footer.referral`: "Giới thiệu bạn" → "Giới thiệu bạn bè" (converged with `loyalty.referEarn`, glossary G10 ratified).
- **fix(i18n)** — Added vi `stitch.accountDashboard.errorDescription` — Account Dashboard error state now renders translated copy instead of en fallback.
- **docs** — `.ai/context/glossary.vi-en.yaml` ratified (referral convergence note).
- **test** — `src/__tests__/locales-glossary.test.ts` regression guard: referral labels + errorDescription key + JSON validity — locale drift now fails CI.
- **fix(worker)** — `phone-auth-handler.ts` safeWaitUntil: Hono executionCtx getter throws under `router.request()` in tests → background call sites wrapped, prod behavior unchanged.
- **fix(test)** — promotion-card usage-count assertion exact-matched `/^10\/100 luot dung$/` (was colliding with "Con 110 ngay" expiry label under /10/ regex).
- 359 files / 3269 tests green; tsc exit 0; review PASS.

### 🔧 UX Token Migration — Font Stacks → Aura Tokens (Stitch Scope)

- **refactor(stitch)** — Migrated 23 stitch/theme files + 5 pages from literal font stacks (`'Space Grotesk'`, `'Libre Caslon Text'`, `'Cormorant Garamond'`) to aura design tokens (`--aura-font-body`, `--aura-font-display`, `--aura-font-display-serif`, `--aura-font-mono`). Legacy fonts were never webfont-loaded (index.html only loads Quicksand + Be Vietnam Pro), so literals were broken fallbacks to generic system fonts — this is a rendering fix.
- **refactor(theme)** — `src/theme/aura-tokens.ts` fontFamily now references CSS vars instead of literals.
- **fix(stitch)** — Removed dead `@import` Google Fonts URL from `StitchAdminLoginNew-styles.ts` (Cormorant Garamond + Space Grotesk no longer referenced by any rule).
- **fix(styles)** — Corrected stale font comment in `src/styles/global.css` (was "EB Garamond + Space Grotesk"; actual stack is Quicksand + Be Vietnam Pro).
- **fix(stitch)** — Collapsed redundant `var(--aura-font-display-serif, var(--aura-font-display))` fallbacks to bare `var(--aura-font-display-serif)` in about-page CTA/hero sections for pattern consistency.
- **docs** — Updated `docs/01_GOAL.md`, `docs/03_ARCHITECTURE.md` typography sections to reflect actual token stack (Quicksand display / Be Vietnam Pro body / `--aura-font-mono`).

### 🔧 pretix Event Ticketing Bridge (Pillar 07 Complete)

- **feat(pretix)** — Added `worker/src/lib/pretix-client.js`: pretix REST API HTTP client with Token auth. Supports listEvents, getEvent, listItems, listOrders, getOrder, redeemCheckin, listWebhooks, createWebhook. Retry on 5xx (1 attempt), structured error handling with PretixApiError class. Graceful skip when PRETIX_API_URL unset.
- **feat(pretix)** — Added `worker/src/routes/pretix.js`: Hono router with 6 API endpoints.
  - `GET /api/pretix/events` — List events + ticket types from pretix.
  - `GET /api/pretix/events/:slug` — Get single event with items.
  - `GET /api/pretix/orders` — List recent orders (admin).
  - `POST /api/pretix/webhook` — Receive pretix webhook events (order.placed, order.paid, order.canceled, order.refund.done). HMAC-SHA256 signature validation.
  - `POST /api/pretix/checkin` — Proxy check-in scan (QR secret to pretix redeem API). Returns green/yellow/red status.
  - `POST /api/pretix/generate` — Generate branded social post content from event data (for Mixpost cross-posting).
- **feat(pretix)** — Registered `pretixRouter` at `app.route('/api/pretix', pretixRouter)` in `worker/src/index.js` (27 route modules total).
- **feat(pretix)** — Webhook handler: HMAC-SHA256 signature validation, D1 sync via `ticket_orders` table, status lifecycle management (placed/paid/canceled/refunded), webhook auto-registration on startup.
- **feat(pretix)** — Docker Compose (`docs/docker-compose.pretix.yml`): PostgreSQL 15 + Redis 7 + pretix/standalone:stable on port 9001, pretix cron container.
- **test(pretix)** — 25 TDD tests in `tests/pretix-bridge.test.js`. Coverage: PretixClient auth/retry/errors, Hono route validation (events list, event detail, orders list, webhook HMAC + 5 actions, check-in 3 statuses + missing secret, generate post content). All pass.
- **docs** — Added `docs/pretix-setup-guide.md`: bilingual (Vietnamese + English) setup guide covering Docker deployment, organizer/event setup, API token generation, Worker env vars, widget embed, check-in scanner, troubleshooting.
- **docs** — Added `docs/docker-compose.pretix.yml`, `docs/pretix.cfg`.
- **docs** — Updated 03_ARCHITECTURE.md, 04_ROADMAP.md, 12_CHANGELOG.md for pretix pillar.
- **Total:** 25 new tests, 814/814 total pass (29 suites, 0 build errors).
- **Architecture:** CF Worker Bridge → pretix Docker (VPS, port 9001) → PostgreSQL + Redis. HMAC-SHA256 webhooks. QR-based check-in proxy. JS widget embed for ticket sales.
- **Env vars required:** `PRETIX_API_URL`, `PRETIX_API_TOKEN`, `PRETIX_ORGANIZER`, `PRETIX_WEBHOOK_SECRET`.
- See: `plans/260701-0120-pretix-event-ticketing/`

### 🔧 Mixpost Social Media Bridge (Phase 04 Complete)

- **feat(mixpost)** — Added `worker/src/lib/mixpost-client.js`: Mixpost REST API HTTP client with Sanctum Bearer token auth. Supports createPost, listAccounts, listPosts, uploadMedia. Retry on 5xx (2 attempts), structured error handling with MixpostApiError class. Graceful skip when MIXPOST_API_URL unset.
- **feat(mixpost)** — Added `worker/src/routes/mixpost.js`: Hono router with 4 API endpoints + 3 cron function exports.
  - `POST /api/mixpost/posts` — Create scheduled social post with media uploads. Zod validation.
  - `POST /api/mixpost/generate` — Auto-generate post content from D1 data (promotions, menu specials). Returns draft for review.
  - `GET /api/mixpost/accounts` — List connected social accounts (Facebook, Instagram, TikTok).
  - `GET /api/mixpost/posts` — List recent Mixpost posts with status.
- **feat(mixpost)** — 3 cron jobs for automatic social posting:
  - `autoPostDailySpecials` — Daily at 07:00, picks top 3-5 available products.
  - `autoPostNewPromotions` — Daily at 08:00, posts promotions activated in last 24h.
  - `autoPostWeeklyHighlights` — Monday at 09:00, aggregates last 7 days best sellers.
- **feat(mixpost)** — Registered `mixpostRouter` at `app.route('/api/mixpost', mixpostRouter)` in `worker/src/index.js` (26 route modules total).
- **test(mixpost)** — 33 TDD tests in `tests/mixpost-bridge.test.js`. Coverage: API client auth/retry/errors, Hono route validation, content generation templates (promo, daily specials, weekly highlights), cron function logic (empty data, error handling, idempotency). All pass.
- **docs** — Added `docs/mixpost-setup-guide.md`: 290-line bilingual (Vietnamese + English) setup guide covering Docker deployment, API token generation, social account connection, Worker configuration, auto-scheduling, and troubleshooting.
- **docs** — Updated 03_ARCHITECTURE.md, 04_ROADMAP.md, 12_CHANGELOG.md for Mixpost pillar.
- **Total:** 33 new tests, 789/789 total pass (28 suites, 0 build errors).
- **Architecture:** CF Worker Bridge → Mixpost Docker (VPS, port 9000) → Facebook/Instagram. All reads from existing D1 tables (products, promotions, categories). No new DB tables required. Bilingual setup guide with copy-paste commands.
- **Env vars required:** `MIXPOST_API_URL`, `MIXPOST_API_TOKEN`.
- See: `plans/260701-0040-mixpost-social-media-bridge/`

### 🔧 Xibo Digital Signage Pillar (Phase 03 Complete)

- **feat(signage)** — Added `worker/src/routes/signage.js`: Two public read-only API endpoints for Xibo digital signage players.
  - `GET /api/signage/menu` — Categories with available products, grouped by category, sorted by `sort_order`. Joins `products` and `categories` tables. No auth required.
  - `GET /api/signage/promos` — Active promotions from `promotions` table (`is_active = 1`). Returns code, percent, max_discount, min_order, expires_at.
  - Both endpoints set `Cache-Control: public, max-age=300` (5-minute cache). JSON error responses with structured logging.
- **feat(signage)** — Created 3 self-contained HTML widgets in `signage-widgets/`:
  - `menu-board.html` — Category-grouped menu display with product images, prices, and descriptions. Vietnamese/English bilingual rendering. Auto-fetches from `/api/signage/menu`.
  - `promo-screen.html` — Promotional carousel with card layout, discount percentage badges, expiry dates, and carousel indicators. Auto-fetches from `/api/signage/promos`.
  - `welcome-screen.html` — Multi-section welcome screen with welcome greeting, Wi-Fi info, loyalty highlights, and today's specials. Section rotation with indicators. Aura branding.
  - All widgets: zero CDN dependencies, offline-capable (fully self-contained HTML+CSS+JS), inline font fallbacks.
- **feat(signage)** — Registered `signageRouter` at `app.route('/api/signage', signageRouter)` in `worker/src/index.js` (25 route modules total).
- **test(signage)** — Added 30 TDD tests:
  - `tests/signage-api.test.js` (12 tests) — Coverage: menu returns categories with products, menu filters unavailable products, promos returns active promotions, promos returns empty array when none active, Cache-Control header, error handling on DB failure.
  - `tests/signage-widgets.test.js` (18 tests) — Menu Board: category headings, product items with name/price/image, error overlay, fetch endpoint verification. Promo Screen: promo card rendering, expiry dates, carousel indicators, empty state fallback, error overlay. Welcome Screen: welcome section, wifi section, loyalty highlights, today's specials, section rotation indicators, Aura branding. Widget file structure: all 3 widgets exist and contain valid HTML + API_BASE constant.
- **docs** — Added `docs/xibo-setup-guide.md`: 300-line bilingual (Vietnamese + English) setup guide covering Docker deployment on Cloud VPS (2GB RAM), Raspberry Pi 5 player setup, widget configuration, and troubleshooting.
- **docs** — Updated 03_ARCHITECTURE.md, 04_ROADMAP.md, 12_CHANGELOG.md for Xibo pillar.
- **Total:** 30 new tests, 756/756 total pass (27 suites, 0 build errors).
- **Architecture:** CF Worker API → Xibo CMS v4.4.3 (Docker) → Xibo Player (RPi 5) → HDMI → TV. All reads from existing D1 tables (menu, categories, promotions). No new DB tables required.
- See: `docs/xibo-setup-guide.md`

### 🔧 Mautic Marketing Automation Bridge (Phase 04 Complete)

- **feat(mautic)** — Added `worker/src/lib/mautic-client.js`: OAuth2 client credentials auth for Mautic REST API. Supports contact upsert by email, batch upsert (up to 50), segment enrollment, campaign enrollment. Retry with exponential backoff (3 attempts). FastCGI body-token fallback for Mautic instances behind Nginx.
- **feat(mautic)** — Added `worker/src/lib/resend-client.js`: Resend.com email API wrapper. Free tier: 3,000 emails/month, 100/day. Fire-and-forget pattern with 10s timeout. Falls back gracefully when `RESEND_API_KEY` is unset.
- **feat(mautic)** — Added `worker/src/lib/speedsms-client.js`: SpeedSMS.vn API wrapper for Vietnamese SMS. Cost: 490 VND/SMS flat rate (~$6/mo for 300). Brandname sender type (type=2). Phone number normalization to 84xxxxxxxxx format.
- **feat(mautic)** — Added `worker/src/lib/campaign-templates.js`: Vietnamese message templates (winback, birthday, promo). Each returns multi-channel payload `{ subject, html, sms }` for coordinated email + SMS campaigns.
- **feat(mautic)** — Added `worker/src/routes/mautic-bridge.js`: One-way D1-to-Mautic contact sync bridge. Incremental sync via KV cursor (`mautic_last_sync_ts`). Batch upsert in groups of 50. Automatic segment assignment by loyalty tier (BASIC/SILVER/GOLD/PLATINUM), order recency (active/at-risk/inactive), and birthday month.
- **feat(mautic)** — Three campaign enrollment triggers: `detectWinbackCandidates` (30d inactive customers), `detectBirthdayCandidates` (birthday month, dedup against already-redeemed `birthday_discount_used`), `triggerPromoCampaign` (manual with segment filter).
- **feat(mautic)** — Registered Mautic cron tasks in `worker/src/index.js` `scheduled.fetch()`: `syncMauticContacts`, `detectWinbackCandidates`, `detectBirthdayCandidates`.
- **feat(mautic)** — Added `campaign_enrollments` table to `worker/schema.sql` with customer dedup window (30d rolling), campaign type indexing, and Mautic contact ID mapping.
- **test(mautic)** — Added 73 TDD tests across 5 files: `mautic-client.test.js` (27), `mautic-bridge.test.js` (13), `resend-client.test.js` (9), `speedsms-client.test.js` (12), `campaign-triggers.test.js` (12). All pass (726/726 total).
- **docs** — Updated 03_ARCHITECTURE.md, 04_ROADMAP.md, 12_CHANGELOG.md for Mautic pillar.
- **Env vars required:** `MAUTIC_BASE_URL`, `MAUTIC_CLIENT_ID`, `MAUTIC_CLIENT_SECRET`, `RESEND_API_KEY`, `SPEEDSMS_API_KEY`, `SPEEDSMS_API_SECRET`, `MAUTIC_CAMPAIGN_WINBACK`, `MAUTIC_CAMPAIGN_BIRTHDAY`, `MAUTIC_CAMPAIGN_PROMO`, `MAUTIC_SEGMENT_LOYALTY_BRONZE/LOYALTY_SILVER/LOYALTY_GOLD/LOYALTY_PLATINUM`, `MAUTIC_SEGMENT_ACTIVE/AT_RISK/INACTIVE`, `MAUTIC_SEGMENT_BIRTHDAY_THIS_MONTH`.
- See: `plans/260630-2230-mautic-marketing-automation/`

### 🔧 Cal.com Booking Webhook Integration (Phase 01-02 Complete, Phase 03 Finalizing)

- **feat(cal)** — Added `worker/src/routes/cal-booking-webhook.js`: Cal.com webhook receiver handling BOOKING_CREATED, BOOKING_CANCELLED, BOOKING_RESCHEDULED. Validates `x-cal-webhook-secret` header. Table allocator queries `cafe_tables WHERE capacity >= guest_count`, prefers zone match. Idempotency via `cal_booking_uid`. Vietnamese error messages for customer-facing responses.
- **feat(cal)** — Registered route `POST /api/webhooks/cal-booking` in `worker/src/index.js` (24 route modules total).
- **feat(cal)** — Added `cal_booking_uid TEXT` column to `reservations` table + `idx_reservations_cal_uid` index in `worker/schema.sql`.
- **feat(cal)** — Added Cal.com embed widget to `table-reservation.html` with "Dat Ban Nhanh" quick-book section, gold-themed button, dark theme popup, month view.
- **feat(cal)** — Added Cal.com quick-book styling in `table-reservation.css` using Bazi v5.1 tokens.
- **fix(cal)** — Changed `t.seats` → `t.capacity` in `worker/src/routes/reservations.js` to match actual schema column name.
- **test(cal)** — Added `tests/cal-booking-webhook.test.js` with 8 TDD tests covering: valid booking creation, missing/wrong secret (401), invalid payload (400), no tables available (409), idempotent duplicate (200), cancellation flow, zone preference allocation. All pass.
- **docs** — Updated 03_ARCHITECTURE.md, 04_ROADMAP.md, 12_CHANGELOG.md for Cal.com pillar.
- See: `plans/260630-2147-cal-com-reservations/`

### 🔧 ERPNext Migration (Phase 01-06)

- **ERPNext Migration (Phase 01-06):** Replaced Odoo JSON-RPC with ERPNext REST API. New files: erpnext-client.js, erpnext-crm/product/accounting clients, 3 route handlers, 3 lib mappers, admin ERPNext sync page, DB migration SQL, 3 ADRs. Code review complete (9 issues fixed). 904 tests pass (0 fail, 18 skipped).

### 🔧 ERPNext Migration (Phase 07: Odoo Cleanup)

- **Phase 07 (Odoo Cleanup):** Deleted 22 Odoo files (routes, clients, lib, admin pages, tests). Removed Odoo imports/routes from index.js, cron.js, loyalty.js, orders.js. Added ERPNext stub functions (`processErpnextRetryQueue`, `processErpnextProductSync`) in cron.js. Fixed `orderId` scope bug in erpnext-invoices.js. Updated integration test to use ERPNext naming. Added `erpnext_mappings` and `erpnext_sync_logs` tables to schema.sql (existing `odoo_*` tables preserved for data retention). Updated customers.js to JOIN `erpnext_mappings` instead of `odoo_mappings`. Build: 0 errors, Tests: 645 pass, 0 fail.

### 🔧 Superseded — Odoo Integration (Pillar Complete, Replaced by ERPNext)

- **status** — All 3 phases coded (~90%), pending real Odoo credentials + VAT API for production
- **Phase 1:** Accounting — invoices, retry queue, PDF placeholder
- **Phase 2:** POS/Products — checkout availability check, delta sync cron + webhook, sales order creation
- **Phase 3:** CRM — lead creation, loyalty tier → tag trigger, admin customer notes/tags page
- **docs** — ADR 0013 (Accounting), 0014 (POS Sync), 0015 (CRM Sync) in `docs/06_ADR/`
- **tests** — 859 tests passing, lint clean, 5 new D1 migrations (odoo_mappings, odoo_invoices, odoo_sync_logs, odoo_product_sync, odoo_customer_consent)

### 🔧 Superseded — Odoo Phase 1: E-Invoicing

- **feat** - OdooClient base class: JSON-RPC 2.0, auth caching, retry with exponential backoff
- **feat** - OdooAccountingClient: order → invoice processing, PDF generation placeholder
- **feat** - Routes: `POST/GET /api/odoo/invoices`, `POST /api/odoo/invoices/:orderId/retry`
- **feat** - Admin routes for Odoo sync failure management
- **feat** - Fire-and-forget Odoo trigger on order completion
- **feat** - Enhanced cron retry queue with Odoo sync logging
- **feat** - Database tables: `odoo_mappings`, `odoo_invoices`, `odoo_sync_logs`
- **feat** - 144 unit tests passing (29 skipped for Phase 2/3)
- **feat** - Lint clean, all migrations applied to D1

### 🔧 Superseded — Odoo Phase 2: POS (Sales Orders + Product Sync)

- **feat** - OdooProductClient: availability lookup with KV caching (30s TTL)
- **feat** - searchChangedProducts() for delta sync from Odoo
- **feat** - syncProductsToLocal() batch upsert to odoo_product_sync
- **feat** - updateOdooProduct() with field whitelist + cache invalidation
- **feat** - odoo-sales-mapper: mapOrderToSaleOrder, mapOrderItemToSaleOrderLine, mapCustomerToOdooPartner
- **feat** - POST /api/odoo/sales-orders — create SO from local order (idempotent)
- **feat** - GET /api/odoo/products/:productId/availability — KV-cached stock check
- **feat** - POST /api/odoo/products/sync — delta sync from Odoo to local DB
- **feat** - Migration 002: odoo_product_sync + odoo_sync_failures tables

### 🔧 Superseded — Odoo Phase 3: CRM Sync

- **feat** - OdooCrmClient: createLead, updatePartner, addTag, removeTag, getPartnerInfo
- **feat** - mapLoyaltyTier: bronze→Bronze Member, silver→Silver, gold→Gold, platinum→VIP
- **feat** - POST /api/odoo/leads — create lead from customer signup (consent-aware)
- **feat** - GET /api/odoo/customers/:customerId/notes — pull Odoo partner info
- **feat** - POST /api/odoo/customers/:customerId/tags — add loyalty tier tag
- **feat** - Migration 003: odoo_customer_consent table for GDPR compliance

### 🔧 SMTP Transactional Email (SendGrid)

- **feat** - SendGrid HTTP API wrapper (`worker/src/lib/email.js`) with 10s timeout, fire-and-forget pattern, ctx.waitUntil() support
- **feat** - Order confirmation template (`worker/src/templates/order-confirm.js`) -- Vietnamese layout, itemized table, Aura Cafe branding (#0A1A2E Navy, #C9D6DF Chrome)
- **feat** - Payment receipt template (`worker/src/templates/receipt.js`) -- Vietnamese layout, green success header, payment details
- **feat** - Welcome email template (`worker/src/templates/welcome.js`) -- HTML escaping for XSS prevention, loyalty tier display
- **feat** - Fire-and-forget email triggers in order creation (orders.js), payment webhook (webhooks.js), registration (auth.js), and e-invoice with PDF URL (erpnext-invoices.js)
- **feat** - 14 unit tests (`tests/email.test.js`) covering utility validation, template rendering, edge cases
- **chore** - Updated `.env.example` with SENDGRID_API_KEY, EMAIL_FROM, EMAIL_FROM_NAME

### 🎯 Features

- **feat(kds)** - Realtime order tracking integration using HTTP polling:
  - KDS: 3-second polling with `KdsPollClient`, auto-refresh on status changes
  - Track Order page: 5-second polling with animated timeline updates
  - Success page: Real-time progress bar with toast notifications
  - KDS stats: Now fetch real counts from API instead of hardcoded
  - Sound notifications: Web Audio API beeps for new orders (800Hz) and ready status (1200Hz)
  - All WebSocket dead code removed
  - 556 tests passing, lint clean, production ready
  - See: `plans/260626-1412-realtime-order-tracking-integration/`

### 📚 Documentation

- **docs** - Complete documentation overhaul with standardized 12-docs structure:
  - `00_FOUNDER_MANIFESTO.md` — Vision, mission, values, Bazi principles
  - `01_GOAL.md` — Project objectives, success metrics, scope
  - `02_AGENTS.md` — Agent catalog and usage guide
  - `03_ARCHITECTURE.md` — System architecture, components, data flows
  - `04_ROADMAP.md` — Timeline, milestones, phase planning
  - `05_TASKS/` — Task breakdowns by domain (orders, loyalty, menu, reservations, payments, admin, integration, infrastructure)
  - `06_ADR/` — 12 Architecture Decision Records
  - `07_EVALUATION.md` — KPIs, evaluation framework, monitoring
  - `08_BUSINESS_MODEL.md` — Revenue streams, cost structure, unit economics
  - `09_BEHAVIOR_GRAPH.md` — User journey maps, touchpoints
  - `10_RISK_REGISTER.md` — Risk inventory with mitigation plans
  - `11_GLOSSARY.md` — Terms, acronyms, concepts
  - `12_CHANGELOG.md` — This file, updated
- **docs** - Created `docs/README.md` navigation hub for documentation
- **prompts** - Added `prompts/` directory with 5 prompt files (goal, architect, reviewer, security, business)
- **github** - Added `.github/pull_request_template.md`

### 🏗️ Architecture

- **ADR** - Added 12 Architecture Decision Records covering:
  - Cloudflare Workers platform choice
  - D1 SQLite vs PostgreSQL
  - Static HTML vs SPA frameworks
  - Hono framework adoption
  - JWT authentication
  - Bazi v5.1 design system
  - Rate limiting at Worker layer
  - Audit logging to git-tracked files
  - Payment webhook vs polling
  - KDS polling vs WebSocket
  - PayOS as primary gateway
  - Multi-tier loyalty structure
  - **0013** — Odoo Accounting: JSON-RPC 2.0, retry queue, PDF placeholder
  - **0014** — Odoo POS Sync: KV-cached availability, delta sync, field whitelist
  - **0015** — Odoo CRM Sync: bidirectional customer D1↔Odoo, consent table, tag/loyalty mapping

## [v2.1.0] - 2026-03-31

### 🔧 Maintenance & Cleanup

#### Production Code Quality
- **cleanup** - Xóa 4 console.log còn lại trong js/ (chỉ giữ console.error)
- **fix** - Resolve 2 TODO comments trong checkout.js và config.js về PayOS configuration
- **docs** - Cập nhật README.md với Quick Start section và 11 API endpoints

#### Infrastructure Cleanup
- **cleanup(python)** - Xóa legacy Python files không sử dụng
- **cleanup(test)** - Fix test environment configuration
- **cleanup(root)** - Dọn dẹp files ở root directory
- **git** - Removed .min files khỏi git tracking (CSS/JS minified assets)

#### Version Sync
- **version** - Sync version across package.json, README, CHANGELOG

---

## [v2.0.0] - 2026-03-17

### 🎉 Major Features

#### Cloudflare Migration
- Di chuyển toàn bộ infrastructure sang Cloudflare Pages
- Tích hợp Cloudflare Workers cho edge computing
- Cloudflare D1 database cho lưu trữ dữ liệu
- Cloudflare KV cho auth session storage
- Tối ưu performance với CDN toàn cầu

#### Revenue Engine
- Hệ thống thanh toán đa dạng: COD, MoMo, VNPay, PayOS
- Integration với PayOS production gateway
- Checkout flow tối ưu với QR code payment
- Tự động hóa quy trình xử lý đơn hàng
- Delivery fee calculation theo ward distance
- Free delivery threshold từ 500K → 300K

#### Happy Hour System
- Automatic happy hour detection (2:00 PM - 4:00 PM)
- 20% discount cho tất cả đồ uống
- Visual indicators trong menu
- Auto-apply discount khi checkout

#### Loyalty & Referral Program
- Referral code system cho khách hàng
- 30% commission cho referrer
- 15% discount cho người được giới thiệu
- Commission tracking dashboard
- Withdrawal request system
- Multi-tier loyalty program (Bronze, Silver, Gold, Platinum)

#### Churn Prevention
- 30-day inactive customer detection
- Targeted promo campaigns
- Win-back discount codes
- Customer engagement analytics

#### PWA Features
- Offline mode với service worker
- Add to home screen support
- Push notifications
- App-like experience trên mobile
- Manifest.json với icons

#### SEO Optimization
- Meta tags optimization
- Open Graph tags
- Twitter Card tags
- Structured data (JSON-LD)
- Sitemap generation
- Robots.txt configuration

### 🎨 Design System

#### Material Design 3
- Fully implemented M3 design tokens
- Color system với primary, secondary, tertiary palettes
- Typography scale chuẩn M3
- Component library đồng bộ
- Dark mode support
- Responsive design với breakpoints

### 🛠️ Technical Improvements

#### Testing
- 576 unit tests với Jest
- 14 test suites covering all major features
- Test coverage cho checkout, loyalty, menu, i18n
- Automated testing trong CI/CD

#### Performance
- CSS minification với clean-css
- JavaScript minification với terser
- Image optimization với WebP
- Lazy loading cho images
- Critical CSS inlining
- Code splitting

### 🔧 Fixed Issues

- PayOS clientId hardcoded → environment variable
- Delivery fee threshold từ 500K → 300K
- Font families cập nhật sang Space Grotesk/Inter
- Test failures do class name mismatches
- Mock fetch issues trong tests
- i18n translation keys

---

## [v5.0.0] - 2026-03-14

### 🎉 Features (Tính năng mới)
- **feat(loyalty)** - Thêm chương trình Loyalty Rewards cho khách hàng thân thiết (#2a9de0e69)
- **feat(seo)** - Thêm SEO metadata, PWA service worker support (#66b92ae0b)
- **feat(menu)** - Menu page với filtering, gallery lightbox và JSON data (#37aaf15a6)
- **feat(dashboard)** - Admin dashboard với Order Management, Analytics integration (#9b6dfbf07, #a2fe589c4)
- **feat(fnB-caffe-container)** - Order System, Dark Mode, Responsive và SEO/PWA (#204ea0a76)
- **feat(theme)** - Cập nhật F&B color palette với warm coffee tones + ☕ favicon (#9f277a627)

### 🐛 Bug Fixes
- **fix(responsive)** - Thêm breakpoint styles cho 375px trên menu, dashboard, KDS (#9556d5886)
- **fix(tests)** - Điều chỉnh console.log threshold cho dashboard API logging (#630a8ad24)

### 📦 Performance & Cleanup
- **chore(perf)** - Minify CSS/JS assets và clean console.log production code (#e83b56abf)
- **refactor** - Remove console.log statements từ dashboard.js (#3a733acf7)

### 📚 Documentation
- Admin dashboard verification report (#4d433b7c1)
- Project complete report (#79a8dc39e)
- Responsive fix report với breakpoint audit (#32834b668)
- Frontend UI build report cho admin dashboard (#99c9414f7)
- Release notes v4.42.0 (#88c713d5a)

---

## [v4.42.0] - 2026-03-13

### Features
- Release notes v4.42.0 và fix tests (#88c713d5a)

---

## [v1.0.0] - 2026-03-10

### 🚀 Initial Release
- F&B Caffe Container Initial Launch (#0df1b0c0f)
- Complete F&B Container website build (#e98a4fae7)

---

## Version History

| Version | Date | Description |
|---------|------|-------------|
| v2.1.0 | 2026-03-31 | Production cleanup: console.log removal, TODO resolution, Python legacy cleanup, test environment fixes, .min files removed from git |
| v2.0.0 | 2026-03-17 | Cloudflare migration, Revenue Engine, Happy Hour, Loyalty Referral, Churn Prevention, PWA, SEO |
| v5.0.0 | 2026-03-14 | Loyalty program, PWA, SEO, Admin dashboard |
| v4.42.0 | 2026-03-13 | Cleanup và performance improvements |
| v1.0.0 | 2026-03-10 | Initial launch |

---

## Semantic Versioning

Dự án tuân theo [Semantic Versioning](https://semver.org/):
- **MAJOR** - Thay đổi không tương thích ngược
- **MINOR** - Tính năng mới, tương thích ngược
- **PATCH** - Bug fixes, tương thích ngược
