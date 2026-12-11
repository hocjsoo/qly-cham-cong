# Runbook rollback & sự cố — ET Office Portal

> Phạm vi: frontend Vercel, backend Render **free tier** (giữ ấm bằng keepwarm, xem `docs/ops/monitoring.md`), MongoDB Atlas. Quy tắc công: `docs/business/labor-rules.md`.
> **Đọc kỹ mục 4 trước khi cần:** trong repo **chưa có lệnh restore**. `server/src/database/backup.js:115` chỉ xuất (`exportDatabaseBackup`) — khôi phục DB là việc import thủ công bằng script riêng phải viết lúc xảy ra sự cố, chưa từng drill.

## 0. Xác định tầng lỗi trước khi rollback (5 phút)

1. `curl -fsS https://et-office-backend.onrender.com/api/health` — trả 200/`OK` là backend+DB sống; 503/`DEGRADED` là DB mất kết nối (đừng rollback code, xem mục 4); timeout/treo > 90s là service đang ngủ/khởi động lại.
2. GitHub Actions → workflow **KeepWarm** (`.github/workflows/keepwarm.yml`, cron `*/5`): run gần nhất xanh/đỏ, có bị delay không. Lưu ý: repo không hoạt động > 60 ngày thì GitHub tự tắt lịch `schedule` (`docs/ops/monitoring.md`).
3. Nghi phạm theo thời điểm: lỗi xuất hiện ngay sau một lần deploy → rollback code (mục 1–3). Lỗi không gắn với deploy → nghi hạ tầng/DB trước.

## 1. Rollback frontend (Vercel) — vài giây

1. Vercel dashboard → project frontend → **Deployments**.
2. Chọn deployment production **xanh gần nhất trước bản lỗi** → **Promote to Production** (nếu project bật tính năng này) hoặc **Redeploy** đúng deployment đó.
3. Kiểm chứng: mở trang chủ, đăng nhập bằng tài khoản thật, mở 1 trang dữ liệu. Frontend chỉ là SPA tĩnh (`client/vercel.json`), rollback này không đụng dữ liệu.

## 2. Rollback backend (Render) — vài phút

Render free, service cấu hình trên dashboard (repo chưa có `render.yaml` — mọi thay đổi cấu hình service là thao tác tay của chủ tài khoản).

1. Render dashboard → service backend → **Manual Deploy** → **Deploy a specific commit** → chọn commit trước bản lỗi. (Nhanh nhất lúc khẩn cấp; lịch sử git không đổi.)
2. Đợi deploy xong rồi mới kiểm tra: `curl -fsS https://et-office-backend.onrender.com/api/health` phải trả 200/`OK` kèm `db: connected`. Lần ping đầu sau deploy có thể mất 30–60s cold start — chờ, đừng deploy lại chồng.
3. Nếu muốn giữ lịch sử sạch về lâu dài: thay bước 1 bằng `git revert <sha-bản-lỗi>` rồi push `main` để auto-deploy chạy lại từ git.

## 3. Nguyên tắc git khi rollback

- **Ưu tiên `git revert`** (tạo commit đảo ngược) trên `main` — không viết lại lịch sử đã deploy.
- Chỉ dùng `git reset --hard` cho commit **chưa từng lên production** và phải chắc chắn không ai khác đã pull.
- Branch protection chưa bật cho tới khi chủ tài khoản thực hiện OP-10; tới lúc đó push thẳng `main` vẫn được — tự kỷ luật: sửa nóng qua revert commit, không sửa trực tiếp trên máy đang chạy.

## 4. Khôi phục DB từ backup tay — CHƯA CÓ LỆNH SẴN

Bản backup hiện có: `server/backups/backup_et_office_portal_2026-12-11_12-10-01.json.gz` (12,4MB, chạy tay 11/12/2026; các bản cũ hơn từ 28/09–11/10/2026 trong cùng thư mục). Backup được tạo bằng `node server/src/database/backup.js` (chiều export, `backup.js:93-115`).

Sự thật cần biết trước:

- Repo **không có** script restore/import và không có `mongorestore` đóng gói. Khi mất DB, phải **viết script import tạm**: giải nén `.json.gz` → đọc `collections{}` → `insertMany` từng collection vào DB đích (giữ nguyên `_id`), rồi đối chiếu `total_documents`/`total_collections` trong header của file với số đếm thực tế sau import.
- Chưa từng drill: thời gian khôi phục **chưa đo được** — đừng hứa RTO với ai cả. Lần đầu khôi phục thật sẽ là lần đo đầu tiên.
- File nằm trên máy dev duy nhất (`server/backups/` bị gitignore) — mất máy này là mất cả backup. Đây là rủi ro đã biết, chủ tài khoản tự chịu trách nhiệm tần suất chạy backup tay (khuyến nghị: trước mỗi lần chốt công tháng và trước mỗi đợt deploy lớn).

Trình tự khi phải khôi phục:

1. Chụp giữ nguyên file `.json.gz` cần dùng (đừng ghi đè bằng lần chạy backup mới).
2. Tạo DB/cluster đích sạch trên Atlas; viết script import tạm theo mô tả trên (file script để ngoài repo hoặc thư mục scratch, không commit secret).
3. Import → đếm lại documents từng collection, so với header backup; sai lệch thì dừng, không cắt production.
4. Đổi `MONGODB_URI` trỏ sang DB đích → kiểm tra `/api/health` `db: connected`, đăng nhập thử, mở 1 tháng chấm công đã chốt đối chiếu số liệu.
5. Chỉ khi khớp mới coi là khôi phục xong; ghi lại thời gian thực tế vào cuối file này.

## 5. Checklist sự cố 8h sáng (giờ chấm công)

1. Đừng kêu nhân viên F5 liên tục — mỗi request khi backend đang dậy cộng thêm tải cold start. Thông báo chờ 2–3 phút.
2. `curl` health trước (mục 0). Treo/timeout lần đầu: rất có thể chỉ là cold start 30–60s của Render free sau khi keepwarm bị trễ — chờ thêm 1 nhịp rồi thử lại.
3. Xem KeepWarm run gần nhất trên GitHub Actions: xanh nhưng giờ ping lệch xa thực tế → cron bị delay khi GitHub tải cao, chấp nhận, theo dõi thêm vài phút.
4. Health 503 + `db: disconnected` → **không rollback code**; đây là lỗi DB/Atlas, chuyển mục 4 (hoặc chờ Atlas là phương án đúng nếu hạ tầng Atlas đang sự cố — kiểm tra status.mongodb.com trước khi khôi phục đè dữ liệu).
5. Lỗi gắn với deploy vừa xong → rollback theo mục 1 (frontend) và/hoặc mục 2 (backend), đúng thứ tự backend trước frontend: frontend mới gọi backend cũ vẫn chạy được, chiều ngược lại dễ lỗi API.
6. Backend dậy lại: nhân viên chấm công bình thường (mốc giờ là lúc server nhận request). Kiểm tra 2–3 nhân viên đầu tiên đã qua được, báo hết sự cố.
7. Sau sự cố: ghi 3 dòng vào cuối runbook này — thời điểm, số phút gián đoạn, nguyên nhân. Không ghi thì lần sau lại mò từ đầu.

## Sau deploy đợt đóng băng T1/T5 (OP-3) — neo dữ liệu cũ

Cơ chế đóng băng (`frozen_t1/frozen_t5`) chỉ chạy từ thời điểm deploy OP-3 trở đi. Các tháng đã chốt **trước** đợt deploy chưa có frozen: khi đọc vẫn fallback tính sống theo Settings hiện hành — đúng hành vi cũ trước OP-3, không phải hồi quy và không tự trôi thêm nếu Settings không đổi.

Ngay sau deploy, **trước lần đổi Settings đầu tiên**, neo hiện trạng các tháng đã chốt cũ:

1. Với từng tháng đã chốt: mở khoá → khoá lại ngay (không sửa entry nào ở giữa). Mỗi tháng ~5 phút thao tác tay trên trang Chốt công.
2. Lúc khoá lại, freeze ghi `frozen_t1/frozen_t5` theo windows hiện hành — tức đóng băng đúng số đang hiển thị hôm nay, không làm lệch quá khứ.
3. Tháng nào bỏ qua bước này thì vẫn fallback tính sống như trước deploy: đổi Settings sau đó sẽ làm số tháng cũ trôi theo — chỉ còn rủi ro cũ đã biết, không phải lỗi mới.

Chỉ cần làm một lần cho các tháng đã chốt tính đến ngày deploy. Từ các tháng chốt sau này, freeze tự chạy trong đúng thao tác khoá.

## Nhật ký sự cố

_(chưa có sự cố nào được ghi)_
