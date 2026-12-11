# QA-4 — DB thật test (MongoMemoryReplSet): xác nhận QA-4a + cách chạy

Trạng thái: **ĐÃ UNLOCK + ĐÃ CHẠY THẬT (task-1 đóng, 706/706)** — `npm run test:db`:
15 PASS / 0 FAIL (~0.8s khi binary đã cache; lần đầu tải mongod vào
`server/node_modules/.cache/mongodb-memory-server`, CI dùng `MONGOMS_DOWNLOAD_DIR`
= `server/.cache-mongodb-binaries` + actions/cache).
File trong thư mục này **không thuộc runner mặc định** (`server/tests/runner.js`):
orphan-check đã được sửa để loại trừ tiền tố `db/` (xem `findOrphanTestFiles` trong runner).
Runner mặc định sau unlock: vẫn 706/706 PASS.

## QA-4a — 4 điểm đã xác nhận trên code hiện tại

1. **Cách nối DB — harness tự connect, không sửa prod, không gọi `connectDB()`.**
   `server/src/database/db.js:17-20`: khi `NODE_ENV=test`, `connectDB()` trả `null` và
   không bao giờ nối Atlas. Harness (`harness.js`) do đó tự `mongoose.connect()` tới URI
   của MongoMemoryReplSet — URI này do thư viện sinh ở máy local/in-process, không có đường
   nào trỏ tới Atlas prod. Guard zero-impact của prod giữ nguyên, không cần sửa `db.js`.
2. **Replica set 1 node trong CI:** transaction (`startSession`/`withTransaction` ở
   `requestController.js` approve) chỉ chạy trên replica set. `MongoMemoryReplSet`
   count=1 + `storageEngine: 'wiredTiger'` trong harness. Việc cache binary mongod trên CI
   và job `backend-db` thuộc bước unlock (lead), không nằm trong đợt chuẩn bị này.
3. **Unique index là nguồn sự thật cho kịch bản b** (`syncIndexes()` trước mỗi lần seed):
   - `server/src/models/Attendance.js:198` — `{user_id, date}` unique
   - `server/src/models/PayrollTimesheetEntry.js:30` — `{user_id, date}` unique (ràng buộc ghi chốt công)
   - `server/src/models/TimesheetLock.js:50` — `{month, year, user_id}` unique
   - `server/src/models/LeaveBalance.js:27` — `{user_id, year}` unique
   - Kèm theo: `Request.js` — unique partial `{source_attendance_id}` cho đơn auto-heal (idempotency ca nguồn).
4. **Ranh giới:** thư mục này chỉ chứa test + harness. Không sửa logic prod. Nếu E2E thật lộ
   bug (ví dụ duplicate-key trả 500 thay vì lỗi nghiệp vụ), mở ticket BE riêng; khi đó
   test ở đây là tiêu chí nghiệm thu của ticket, không phải việc sửa tại chỗ.

## Kịch bản trong `moneyFlows.test.js` (map với luồng tiền)

- **a. Duyệt đơn trừ phép + rollback:** PUT `/api/requests/:id/approve` (admin token,
  `authMiddleware` đọc `decoded.userId` — `authMiddleware.js:31`). Trừ phép qua
  `deductLeaveOnApproval` (`leaveBalanceController.js`, `bal.save({session})`).
  Ép lỗi rollback bằng cách patch `LeaveBalance.prototype.save` ném lỗi khi có `session`,
  khôi phục trong `finally`.
- **b. Chốt công:** insert trùng `PayrollTimesheetEntry` cùng `{user_id,date}` phải dính
  duplicate-key (11000); PUT `/api/payroll-timesheet/entry` vào tháng đã khóa
  (`TimesheetLock month/year, user_id=null, is_locked=true`) phải bị chặn 403.
- **c. Auto-heal:** gọi thẳng `healUnclosedShiftForCheckin(att, now)` từ
  `attendanceController` trên Attendance thật trong DB (conditional update
  `check_out_time: null`), assert ca được khép tạm + đúng 1 đơn `forgot_checkout`
  gắn `source_attendance_id`, gọi lần 2 không sinh đơn trùng.
  Lưu ý: đây là test tầng service+DB, chưa phải HTTP check-in end-to-end (payload GPS/
  geofence nặng) — nâng cấp sau khi unlock nếu cần.

## Việc đã làm khi unlock (task-1 xong)

1. `cd server && npm i -D mongodb-memory-server` — xong (v12, kèm `package-lock.json`).
2. Script `"test:db": "node tests/db/moneyFlows.test.js"` trong `server/package.json` — xong.
3. Job CI `backend-db` trong `.github/workflows/ci.yml` + cache binary — xong.
4. Đối chiếu chữ ký sau đợt 1: approve trả 200 (`res.json` mặc định), heal vẫn
   `healUnclosedShiftForCheckin(shift, now)` (nay ở `services/autoHealService.js:101`,
   re-export qua `attendanceController`), điểm ép lỗi `bal.save({session})`
   (`leaveBalanceController.js:128`) còn nguyên — không phải sửa điểm lệch nào trong test.
5. Số liệu: A 4/4, B 3/3, C 3/3, D 5/5 PASS; job local ~1.5s tổng (test 0.78s).

## `concurrency.test.js` (QA-5, task-9) + `freezeOp3.test.js` (QA10, task-10)

- Script `test:db` chạy nối tiếp 3 file: `moneyFlows -> concurrency -> freezeOp3`.
- `concurrency.test.js`: 4 kịch bản × 3 rounds (approve song song, check-in trùng,
  đua khóa/ghi entry, confirm-suggestions song song).
- `freezeOp3.test.js`: 3 kịch bản OP-3 × 2 rounds — khóa riêng từng nhân viên (người khóa
  frozen T1, người khác trôi theo Settings mới), lễ đi làm T5 qua freezeMonth + Chủ Nhật
  giữ gợi ý sống, và `/export` tháng đã khóa giữ T1/T5 = frozen trong file Excel.
