# Giám sát & giữ ấm (Render free tier)

## Endpoint health

- `GET https://et-office-backend.onrender.com/api/health` — kiểm tra server đang sống (qua `curl -fsS`).

## Cách giữ ấm hiện tại

- Workflow `.github/workflows/keepwarm.yml` (job `KeepWarm`) chạy cron `*/5` phút, ping GET `/api/health` bằng `curl -fsS`.
- GitHub cron không đúng từng phút tuyệt đối (có thể trễ, bị delay khi tải cao) — đây là lưới phụ, không đảm bảo tuyệt đối.
- Log mỗi lần ping được upload artifact, retention 7 ngày (nếu đặt được).

## Khuyến nghị

- Khi có điều kiện, thêm **UptimeRobot** (miễn phí) ping `/api/health` mỗi 5 phút: chạy đúng lịch hơn GitHub cron và có cảnh báo khi endpoint chết.
- Render free tier **cold start 30–60s** sau thời gian ngủ: request đầu tiên sau idle có thể chậm tương ứng — chấp nhận được với ping giữ ấm, nhưng lưu ý khi đánh giá "backend chậm lúc mới mở".

## Giới hạn cần biết

- Ping giữ ấm chỉ giữ container không ngủ; không thay thế monitoring thật (uptime, cảnh báo lỗi, log tập trung).
- Nếu repo không có hoạt động trong thời gian dài, GitHub có thể tự tắt lịch `schedule`.
