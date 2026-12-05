# Báo Cáo Triage Bằng Chứng Mã Nguồn — 11 Open Issues (`#238`–`#248`)

- **Repository**: `huuthongdongthap/FnB-Container-Caffe`
- **Base Commit kiểm chứng**: `origin/main` @ `4dfafd3d` (sau khi PR `#249` đã merge)
- **Nhánh tích hợp mục tiêu**: `fix/issues-238-248-unified` (1 PR thống nhất, liệt kê riêng từng dòng `Closes #238` … `Closes #248`)
- **Tổng số issues kiểm chứng**: **11/11 open issues (`#238`–`#248`)**

---

## Bảng Tổng Hợp Trạng Thái Bằng Chứng (11/11 Issues)

| Issue | Nhóm | Trạng thái trên `4dfafd3d` | Bằng chứng & Hướng xử lý |
|---|---|---|---|
| **#238** | Admin Loyalty, Birthday & Dynamic Pricing | `ALREADY_FIXED_IN_PR249` | Đã sửa hoàn chỉnh trong PR `#249` (`admin-loyalty.ts`, `openapi-loyalty-handlers/admin-handlers.ts`, `mautic/contact-sync.ts`, `birthday.ts` ICT/NYE cycle, `dynamic-pricing.ts` overnight rule, regression test `wave5-loyalty-storefront-regressions.test.ts`), chưa tự đóng trên GitHub do giới hạn cú pháp gộp `Closes` -> gắn dòng `Closes #238` riêng. |
| **#239** | Audit Logs, Recruitment RBAC & MRR | `ALREADY_FIXED_IN_PR249` | Đã sửa hoàn chỉnh trong PR `#249` (`admin-audit-logs-handlers`, `recruitment.ts`, `staff-recruitment-tab.tsx`, `mrr_snapshots.tenant_id` + `20261125_01`, `wave6-saas-crm-push-ai-regressions.test.ts`) -> gắn dòng `Closes #239` riêng. |
| **#240** | AI Concierge, Signage, Telemetry, Pretix, Zalo OA | `ALREADY_FIXED_IN_PR249` | Đã sửa hoàn chỉnh trong PR `#249` (`signage.ts`, `customer-assistant.ts`, `recommendations.ts`, `container-telemetry.ts`, `pretix-handlers/*`, `zalo-webhook.ts`, `wave6-saas-crm-push-ai-regressions.test.ts`) -> gắn dòng `Closes #240` riêng. |
| **#241** | Inventory Edit / Stocktake | `CONFIRMED` | Form sửa/kiểm kê gửi đè `current_stock`/`cost_per_unit` từ snapshot cũ và tính lệch sai số kiểm kê -> tách cập nhật metadata với điều chỉnh tồn/giá vốn và tính delta theo tồn kho live tại D1 (`Cụm A: /tmp/pr-fix-inv`). |
| **#242** | Inventory / BOM Partial Deduction | `CONFIRMED` | `deductInventoryForOrder` lỗi giữa chừng rồi retry bỏ qua phần nguyên liệu chưa trừ, gây lệch ledger và tồn kho đối ứng -> đảm bảo idempotency theo từng nguyên liệu / nguyên tử khi retry (`Cụm A: /tmp/pr-fix-inv`). |
| **#243** | Inventory / Concurrent PO WAC | `CONFIRMED` | Hai PO nhập đồng thời đọc-sửa-ghi `cost_per_unit` bằng JS làm ghi đè giá vốn bình quân -> chuyển công thức WAC vào SQL nguyên tử trong `UPDATE` (`Cụm A: /tmp/pr-fix-inv`). |
| **#244** | Home Assistant Live Dispatch | `CONFIRMED` | Toggle/automation khi có cấu hình HA thật vẫn trả `success` và ghi `dispatched` mà không gửi lệnh HA -> gọi `fetch` thật tới `/api/services/...`, kiểm tra `res.ok` và fail-closed khi upstream lỗi (`Cụm B: /tmp/pr-fix-iot`). |
| **#245** | Frigate Upstream Error Fallback | `CONFIRMED` | Khi Frigate upstream lỗi, handler thay bằng mock events, lưu vào D1 và báo `mock: false` -> fail-closed 502/503, không tạo/lưu mock events khi upstream lỗi (`Cụm B: /tmp/pr-fix-iot`). |
| **#246** | Frigate Polling & Occupancy | `CONFIRMED` | Polling giữ `end_time` cũ khi upsert và `current_occupancy` đếm sự kiện đã kết thúc thay vì track đang hoạt động -> cập nhật `end_time` chuẩn khi upsert và lọc đúng track active (`end_time IS NULL`) (`Cụm B: /tmp/pr-fix-iot`). |
| **#247** | CI / Lint Unused Vars | `ALREADY_FIXED_ON_MAIN` | Kiểm chứng trực tiếp trên `4dfafd3d`: `npm run lint --silent` (với `--max-warnings=0`) trả về `exit code 0` (0 errors, 0 warnings) -> gắn dòng `Closes #247` riêng. |
| **#248** | Tests / Migrations Count | `ALREADY_FIXED_ON_MAIN` | Kiểm chứng trực tiếp trên `4dfafd3d`: `web-payment-and-staging-gates.test.ts` pass `16/16` (đã cập nhật `71 forward / 27 down`, `lint:migrations` exit 0) -> gắn dòng `Closes #248` riêng. |

---

## Unresolved Questions
- Không có. Cả 2 luồng triển khai song song (`Cụm A: #241–#243` và `Cụm B: #244–#246`) không giao thoa file.
