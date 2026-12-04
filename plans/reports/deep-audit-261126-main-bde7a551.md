# Báo Cáo Deep Audit Toàn Repo — `origin/main` (`bde7a551`)

- **Repository**: `huuthongdongthap/FnB-Container-Caffe`
- **Base Commit**: `origin/main` @ `bde7a551` (0 open issues, sau khi PR `#249` & `#250` đã merge)
- **Nhánh sửa lỗi mục tiêu**: `fix/deep-audit-261126` (1 PR thống nhất)
- **Tổng số phát hiện thực tế đã xác minh**: **13 lỗi (8 P1, 5 P2)** — 0 P0.

---

## 1. Bảng Tổng Hợp 13 Phát Hiện Đã Xác Minh

| # | Mức độ | Mảng | Vị trí (`file:line`) | Lỗi thực tế & Hướng khắc phục |
|---|---|---|---|---|
| **1** | `P1` | Orders / Shipper | `packages/domain/order/commands/update-order.ts:26-32,119-128,150-163`, `worker/src/routes/orders-core.ts:145` | `updateOrder` không truyền `actorId` xuống `transitionOrderStatus` (khiến shipper được gán bị từ chối `403` khi chuyển trạng thái) và nhánh sửa field không kiểm tra `assigned_shipper_id` -> truyền `user?.id` qua `updateOrder`, thêm `assigned_shipper_id` vào `SELECT` và siết kiểm tra sở hữu. |
| **2** | `P1` | Orders / POS `pay_now` | `packages/domain/order/commands/create-order.ts:815-848,904-919` | `rollbackCommittedOrder()` khi vượt `perCustomerLimit` xóa `orders`/`payments` nhưng không xóa `cash_payment_attributions` và không trừ lại `staff_shifts.cash_sales`/`total_sales`/`order_count` -> rollback đủ cả attribution và counters của ca. |
| **3** | `P2` | OpenAPI Orders | `worker/src/routes/openapi-orders-handlers/order-write-handlers.ts:186-196` | `shipper`/`rider` có thể sửa `notes`/`delivery_time` trên đơn không phải `delivery` hoặc đơn gán cho shipper khác khi bỏ qua `status` -> bổ sung kiểm tra `order_type === 'delivery'` và `assigned_shipper_id === user.id`. |
| **4** | `P1` | Inventory CAS | `worker/src/routes/openapi-inventory-handlers/movement-handlers.ts:477-498,528-714` | `expectedStock`/`expectedUpdatedAt` chỉ kiểm tra in-memory, `UPDATE ingredients`/`inventory_items` thiếu SQL CAS `WHERE` và `changes === 0 -> 409` -> hai lệnh kiểm kê đồng thời cùng cộng tồn kho -> bổ sung SQL CAS + trả `409 Conflict`. |
| **5** | `P1` | Inventory CAS | `worker/src/routes/openapi-inventory-handlers/ingredient-handlers.ts:877-889` | Nhánh `usingCanonical === true` (`UPDATE inventory_items`) bỏ qua `casSql` và không kiểm tra `changes === 0` -> bổ sung `casSql` + trả `409 Conflict` / `404`. |
| **6** | `P1` | Inventory WAC | `worker/src/routes/openapi-inventory-handlers/purchase-order-handlers.ts:1530-1561,1611-1625` | Nhánh `usingCanonical === true` bỏ qua cập nhật WAC trên `inventory_items`, và nhánh mirror không cập nhật `unit_cost` -> áp dụng công thức SQL WAC cho cả `cost_per_unit` và `unit_cost`. |
| **7** | `P2` | Inventory PO Rollback | `worker/src/routes/openapi-inventory-handlers/purchase-order-handlers.ts:1326-1386` | `rollbackAppliedUpdates()` hoàn lại tồn kho nhưng không khôi phục `cost_per_unit`/`unit_cost` cũ -> lưu `previousCostPerUnit` và khôi phục khi rollback. |
| **8** | `P2` | Frontend Inventory | `src/pages/admin/Inventory.tsx:37,85-110,237-242` | `selectedIngredient` lưu bản copy tĩnh và không refetch `admin-inventory-ingredients` khi nhận `409 Conflict` -> lưu `selectedIngredientId` để derive từ query mới nhất và `invalidateQueries` khi gặp `409`. |
| **9** | `P1` | Dynamic Pricing | `worker/src/routes/dynamic-pricing.ts:161,263-328,367` | Giỏ 99–100 món vượt giới hạn 100 biến SQL của D1 (`...ids, tenantId, tenantId`), rơi xuống fallback không có `cost_price` làm vượt chốt sàn biên lợi nhuận `min_margin_percent` -> chia batch `<= 90` và bổ sung `cost_price` vào fallback. |
| **10** | `P1` | Birthday Auth | `worker/src/routes/birthday.ts:302-309,331-338` | `GET/PUT /config` chỉ gọi `requireAuth` khi `JWT_SECRET || Authorization` truthy (fail-open khi thiếu `JWT_SECRET`) -> gắn `requireAuth` vô điều kiện. |
| **11** | `P1` | Subscriptions Auth | `worker/src/tree/subscriptions/invoice-handlers.ts:95-101` | `listInvoices` khóa 401 theo `Boolean(c.env?.JWT_SECRET || authHeader)` (fail-open khi thiếu `JWT_SECRET`) -> trả 401 vô điều kiện khi `!isBareUnitStub && !authUser`. |
| **12** | `P2` | Subscriptions / MRR | `worker/src/tree/subscriptions/sub-handlers.ts:280-289`, `mrr-calculator.ts:64-66` | Tính `monthStart` theo UTC thay vì ICT (`+07:00`), lệch tháng từ `00:00–06:59` ngày mùng 1 ICT -> chuyển sang mốc đầu tháng theo UTC+7. |
| **13** | `P2` | Admin Audit Logs | `worker/src/routes/admin-audit-logs-handlers/query-handler.ts:167-172` | Lệch dấu phân tách giữa `normalizedDateFrom` (` 00:00:00`) và `normalizedDateTo` (`T23:59:59.999Z`) -> đồng nhất định dạng & mốc ICT (+07:00). |

---

## 2. Các Khu Vực Đã Xác Minh Sạch (Không Còn Lỗi P0/P1)
- PayOS settlement CAS, refund mutation batch guards, shift cash reconciliation snapshot, KDS station tenant checks.
- BOM deduction retry idempotency, inventory forecasting, Reports/P&L/Admin Sales CSV, Home Assistant live dispatch, Frigate fail-closed sync & active occupancy.
- Frontend API contracts (`/api/subscriptions/*`, `/api/auth/*`, `/api/shifts/*`, `/api/orders/*`, `/api/kds/*`, `/mobile/*`), `ShiftHandoverModal` 409 handling, và đồng bộ 3 chiều `worker/schema.sql` == `db/schema.sql` == migration `20261125_01`.
