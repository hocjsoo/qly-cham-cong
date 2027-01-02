# Trạng thái hiện hành — ET Office Portal

Cập nhật: 2027-01-02 (giờ Việt Nam)

## Đợt tối ưu hiệu năng & UX/UI (P0–P2) — HOÀN THÀNH code + rollout

- Commit: `c3f981f` — `perf(attendance,pwa): tối ưu P0-P2, index Atlas, chế độ offline và cache cấu hình` (48 file, +1820/−326), đã đẩy `origin/main`.
- CI: run `53285208359` — success cả 3 job (Backend Zero-Impact, Backend DB MongoMemoryReplSet, Frontend).
- Kiểm thử local: `server` `npm test` 894/894 PASS; `npm run test:db` 85 PASS; `client` `npm run lint` 0 cảnh báo/lỗi; `npm run build` 549 ms.
- Rollout DB (chạy tay 2027-01-02): `cd server && npm run db:indexes` — 8 model đủ index, không xóa index nào; backfill quét 367 đơn, chèn 0 (3.722 thông báo cũ đã khớp).

### Việc đã làm trong c3f981f

- Backend: `GET /api/notifications` chỉ đọc (0 ghi DB khi poll), thông báo đơn từ materialize/backfill idempotent (`npm run db:backfill-notifications`), index MongoDB cho 8 model, ngày chuyển `$regex` → `$gte`/`$lt`, cache cấu hình chấm công 5 giây + xóa cache khi đổi settings, check-in/check-out chạy song song.
- Frontend: PWA manifest icon 192/512 + maskable, service worker trang offline, nút thử lại khi lỗi mạng, tự tải lại trạng thái chấm công khi có mạng, bỏ `manualChunks` để Recharts không preload ở `/login`, `/checkin`; màu tương phản dark/light; bỏ khóa zoom.
- Lưu ý vận hành: Render tự deploy theo `main` (theo runbook); bước tay duy nhất là `db:indexes` (đã chạy).

### Đã xác minh trên production (2027-01-02)

- Backend `GET https://et-office-backend.onrender.com/api/health` → 200, `db: connected`, `environment: production`.
- Frontend `https://qly-cham-cong.vercel.app/login` render form đăng nhập, service worker active (scope `/`), manifest có 4 icon, trang offline hoạt động khi ngắt mạng, có mạng lại về trang đăng nhập; console 0 error.
- Chưa xác minh: SHA deploy trên Render dashboard (máy không có API key Render); đăng nhập/chấm công thật trên production (cần tài khoản test); đo độ trễ thực tế.

## Quy ước làm việc nhóm

- Mỗi agent làm trong session riêng: trước khi báo trạng thái commit/CI/deploy phải kiểm tra trực tiếp `git log -1`, `git status`, `gh run list`, health endpoint — không trả lời theo nội dung chat.
- Trạng thái đợt hiện hành cập nhật tại file này; trước khi bắt đầu việc mới đọc `AGENTS.md` + `docs/STATUS.md` và kiểm tra working tree.
