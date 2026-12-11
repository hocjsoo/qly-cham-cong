# Quy tắc tính công — ET Office Portal

> **Bản nháp từ quy tắc đã chốt 11/12/2026 — chờ HR/khách ký xác nhận.**
> Nguồn sự thật (source of truth) trong code: `server/src/utils/attendanceCalculations.js`.

## Khung ca & giờ công chuẩn

- Ca làm việc: **09:00–12:30** & **14:00–18:30** (tổng 8 giờ/ngày).
- Nghỉ trưa **12:30–14:00 không tính công**: phần giao nhau giữa ca làm và khung nghỉ trưa bị trừ khỏi tổng giờ làm việc.
- Công chuẩn = giờ làm thực tế **trong khung ca** / 8h/ngày.

## Đi muộn, OT, WFH/site/client & ngày lễ

- **Đi muộn không bù bằng OT**: giờ OT không dùng để bù phần đi muộn.
- **OT tính theo giờ thực**, chờ Admin duyệt riêng — hệ thống không tự duyệt OT, không tự trừ giờ tối ở lại.
- **WFH / site / client & ngày lễ là miễn trừ** theo cấu hình/ngày lễ của hệ thống.

## Chốt công

- Tháng đã chốt công thì **không sửa**: đơn được duyệt sau ngày chốt không tính vào tháng đã chốt.

## Lịch sử quy tắc (ngắn)

- **21/10**: tổng giờ không trừ nghỉ trưa.
- **07/12**: chỉ tính giờ trong khung ca (trừ phần ngoài ca).
- **11/12/2026**: trừ thêm giờ nghỉ trưa 1,5h (12:30–14:00) khỏi tổng giờ làm việc — quy tắc hiện hành ở trên.
