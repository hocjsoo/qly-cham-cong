# KẾ HOẠCH SỬA CHỮA ET OFFICE PORTAL — v2 (sau chốt scope của chủ dự án)

Ngày: 11/12/2026 · Baseline: `e50b155` + đợt 1 đang triển khai · Thay thế plan v1 cùng file.

## Ràng buộc đã chốt (không mở lại)
- STK/SĐT công khai toàn công ty: chủ ý minh bạch — KHÔNG khóa. Rủi ro được chấp nhận bằng văn bản này.
- JWT Bearer 7 ngày giữ nguyên — không overhaul, không cookie.
- Anti-fraud fingerprint/step-up: hoãn vô thời hạn (chưa cần động vào).
- Frontend: tối giản — không queue offline, không service worker, không react-query, không tách god-component diện rộng.
- Render: giữ FREE + keepwarm trong repo. Backup: thủ công khi cần (bản gần nhất 11/12/2026, 12,4MB).
- Quy tắc công: luật 11/12 (trong khung ca 09:00–12:30/14:00–18:30, trừ trưa 12:30–14:00, muộn không bù OT, OT giờ thực chờ duyệt).
- Test DB thật: MongoMemoryReplSet trong CI, không chạm Atlas prod.

## Đợt 1 — đang chạy (3 tuyến worker)
| Hạng mục | Trạng thái |
|---|---|
| SE-4 deps: audit 15 vuln (3 critical) → còn 5 moderate exceljs-chain (chấp nhận có ghi chú); gỡ multer/pg; nodemailer 10.x; unzipper override | XONG (lead), test 690/690 PASS |
| Backup thủ công 11/12 (22 collections, 7.292 docs, 12,4MB) | XONG |
| BE-1/2/3 khóa tháng + transaction payroll/correction/verifyFlagged; BE-4 default lunch; SE-2 loại rejected khỏi lương | Đang sửa (worker-backend-lock) |
| FE-2 GPS tươi + chặn accuracy>100m; FE-3 selfie xem trước; OP-14 text luật HistoryPage | Đang sửa (worker-frontend-min) |
| QA-1 gỡ số cứng docs, QA-7a CI mọi nhánh, QA-2 runner từng suite + c8 baseline, labor-rules.md, keepwarm.yml + monitoring.md | Đang chạy (worker-qa-docs) |
| Nghiệm thu tích hợp (task-1): review diff + test + build | Lead, sau khi 3 tuyến xong |

## Đợt 2 — team chuyên gia triển khai + review chéo (board task-2..8)
| Task | Triển khai | Review/Nghiệm thu | Công sức | Phụ thuộc |
|---|---|---|---|---|
| task-2 QA-4 DB thật + 3 E2E tiền | expert-qa | expert-backend review điểm nối DB | 3–4d | đợt 1; mở khoá transaction đợt 2 |
| task-3 BE2-2/SE-9 regex+validate+leak lỗi | expert-backend | expert-security | 1–2d | đợt 1 |
| task-4 SE-8 RBAC chéo | expert-security | expert-backend | 1d | đợt 1; sau task-3 (trùng file) |
| task-5 OP-4/5+BE2-1 audit atomic | expert-backend | expert-ops (acceptance), expert-qa (test DB) | 2–3d | task-2 |
| task-6 OP-3+OP-13+BE2-3 đóng băng/hợp nhất engine | expert-backend | expert-ops (kịch bản đối nghịch), expert-qa (golden) | 5–8d | task-5 |
| task-7 FE tối giản (FE-6/4/10/8) | expert-frontend | lead (build+360px) | 2–2,5d | đợt 1 |
| task-8 OP-11 runbook + OP-15 gộp CLAUDE/AGENTS | expert-ops-product | lead | 0,5d | đợt 1 |

Tổng đợt 2: ~14–19 ngày-người, chạy 2 tuyến song song (QA-4 ∥ FE) ≈ 2 tuần lịch.

## Backlog — chỉ mở khi đạt tiêu chí
- SE-7 gate full-matrix: khi chủ dự án đổi ý minh bạch hoặc có sự cố lộ bảng công.
- SE-13 anti-fraud triệt để (native/kiosk/chấp nhận văn bản): khi người dùng yêu cầu.
- BE2-5 centralize error: khi có incident khó debug. BE2-6 index User/Project: khi explain() chỉ COLLSCAN hoặc >150 nhân viên.
- FE god-component tách lát: khi sửa lần 2 trong file hoặc có người thứ 2 cùng sửa. Queue offline/SW: khi mất lượt thật >1 lần/tháng.
- QA Stryker: tùy chọn khi rảnh, nhắm payrollHours, nightly không gate. OP-17 backup streaming: khi backup tay >50MB/OOM. OP-19 Sentry: khi có người xem alert hằng tuần.
- Việc tay còn treo của chủ TK: bật branch protection (OP-10, 30′), ký chính thức labor-rules.md, kiểm tra NODE_ENV=production trên Render, xác nhận keepwarm workflow enabled.

## Nguyên tắc team
Mỗi việc: 1 người triển khai + 1 người khác review diff; task chạm cùng file chạy tuần tự; lead nghiệm thu bằng test/build thật trước khi mở khoá task phụ thuộc. Sửa transaction/khóa tháng đợt 2 chỉ được bắt đầu sau khi QA-4 (test DB thật) xanh.
