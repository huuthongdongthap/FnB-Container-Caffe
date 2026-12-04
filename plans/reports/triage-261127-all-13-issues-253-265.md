# Báo Cáo Triage Bằng Chứng Mã Nguồn — 13 Open Issues (`#253`–`#265`)

- **Repository**: `huuthongdongthap/FnB-Container-Caffe`
- **Base Commit**: `origin/main` @ `ef3708ae` (sau khi PR `#251` & `#252` đã merge)
- **Nhánh tích hợp mục tiêu**: `fix/issues-253-265-unified` (1 PR thống nhất, 13 dòng `Closes #253` … `Closes #265`)
- **Migration nền tảng (Phase 0 — `12fd0b2d`)**: `20261127_01_reservations_customer_id_and_waitlist.sql` (+ `.down.sql`), đồng bộ 3 chiều `worker/schema.sql` == `db/schema.sql` == replica (`141` bảng, `73 forward / 29 down`).

---

## Bảng Tổng Hợp Phân Cụm 13 Issues (`#253`–`#265`)

| Issue | Đợt / Cụm | Trạng thái | Tóm tắt trọng tâm & Triệt tiêu nợ kỹ thuật |
|---|---|---|---|
| **#253** | Đợt 2 — Wave A | `CONFIRMED` | Deadlock thu COD sau DinDin QC, doanh thu phiên bàn tính cả đơn chưa thu, cộng nhầm chi tiêu/paid đơn huỷ & lệch ngày thực thu P&L. |
| **#254** | Đợt 2 — Wave A | `CONFIRMED` | ERPNext đồng bộ đơn chưa thu với giá trị 0, cho xuất hoá đơn unpaid/cod_pending, thiếu `_metrics` revenue cho COD & thiếu `online_sales` trên ca. |
| **#255** | Đợt 2 — Wave A | `CONFIRMED` | Hoàn tiền bỏ qua khoá HĐĐT, bỏ sót rollback đơn `completed`/`total_spent`, ngõ cụt QR/`bank_transfer` & không atomic với két ca/idempotency. |
| **#256** | Đợt 2 — Wave A | `CONFIRMED` | P&L trừ trùng cash refund vào `cash_payouts`, giao ca cộng đơn PayOS đã huỷ, báo cáo lệch đơn `partially_refunded` & nhảy ngày P&L hoàn nhiều đợt. |
| **#257** | Đợt 2 — Wave A | `CONFIRMED` | Lệch rollback loyalty qua `PATCH` status/update, huỷ Cash/COD chặn cổng `refund-readiness`, thiếu cảnh báo UI đơn chờ hoàn tiền & guard `/cancel`. |
| **#258** | Đợt 1 — Wave B | `CONFIRMED` | `POST /api/orders/split` không cần auth & lệch tổng/mất `session_id`, khách tiêm đơn xuyên tenant qua `X-Tenant-ID`, `claim` bỏ qua `guest_token_hash`, rò quà loyalty xuyên tenant, lộ `/api/saas/me`, `/api/orders/latest` toàn cục. |
| **#259** | Đợt 1 — Wave B | `CONFIRMED` | Lộ PII đơn hàng cho `kitchen`/`shipper`, shipper sửa/huỷ đơn chưa gán, `birthday/redeem` không cần auth, `staff` tạo subscription `1đ` & sửa `/api/categories`, đảo ngược thứ bậc 9 vai trò, Admin Shell thiếu `allowedRoles` theo route & SOP oracle/deadlock. |
| **#260** | Đợt 1 — Wave B | `CONFIRMED` | Hỏng mã giảm cố định (`fixed_amount`), bơm ảo cashback, deadlock PayOS retry và thiếu guard COD. |
| **#261** | Đợt 2 — Wave C | `CONFIRMED` | Trừ kho BOM rơi nguyên liệu, split-brain 2 bảng kho (`ingredients` vs `inventory_items`), lỗi forecasting & catalog. |
| **#262** | Đợt 1 — Wave D | `CONFIRMED` | `POST /api/auth/forgot-password` sập 503 (`INSERT` trần vào `email_verifications`), `/api/saas/signup` sập 500 (`table_qr_codes.tenant_id`), đăng ký thiết bị tăng `auth_version` đá phiên, link chết `/s/default`, `change-password` cập nhật nhầm `users` thay vì `customers`. |
| **#263** | Đợt 1 — Wave D | `CONFIRMED` | Split-brain Loyalty/Rewards, không cộng `total_spent`/tier, lỗi `/admin/customers` và chat unread. |
| **#264** | Đợt 2 — Wave C | `CONFIRMED` | Khách không tự huỷ đặt bàn (`403`, đã thêm `reservations.customer_id` ở Phase 0), treo bàn `Occupied` khi seat khác ngày, thiếu bảng/route `waitlist` (đã thêm bảng ở Phase 0), khoá COD POS Delivery, validation đặt bàn/tuyển dụng, `/api/staff` search email & fields, `/mobile/orders` `+` FAB cho `staff`. |
| **#265** | Đợt 1 — Wave E | `CONFIRMED` | 22 lỗi giao diện khách hàng trên Mobile/Desktop (QR overlap, `#ORD` 404, Account, Tracking, Storefront, i18n). |
