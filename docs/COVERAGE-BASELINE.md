# Coverage Baseline — ET Office Portal (server)

- **Ngày đo:** 11/12/2026
- **Lệnh đo:** `cd server && npm run test:coverage` (`c8 --reporter=text-summary --reporter=text npm test`)
- **Test runner:** 690 passed / 690 total (số do runner tự báo tại thời điểm đo; kiểm tra lại bằng `npm test`)
- **Tổng quan:** Statements 61.29% · Branches 63.07% · Functions 62.01% · Lines 61.29%
- **Gate:** CHƯA đặt coverage gate. Mỗi file là một con số quan sát riêng, không phải một con số toàn cục. Tài liệu này là baseline để đối chiếu khi viết test mới, không dùng để chặn CI.

> Lưu ý phạm vi: coverage % tính trên `server/src/` theo file (c8 text reporter). Các suite mô phỏng (`mutationEngine.test.js`, `raceCondition.test.js`, `transactionRollback.test.js`) không phải test code sản phẩm nên không đóng góp có ý nghĩa vào coverage này.

## Bảng theo file (sắp xếp % Lines tăng dần)

| File | % Lines |
|---|---:|
| `src/controllers/reportController.js` | 7.91 |
| `src/controllers/announcementController.js` | 10.81 |
| `src/controllers/correctionController.js` | 15.84 |
| `src/controllers/notificationController.js` | 17.9 |
| `src/controllers/fundController.js` | 19.04 |
| `src/controllers/leaveBalanceController.js` | 21.51 |
| `src/controllers/locationController.js` | 26.66 |
| `src/controllers/userController.js` | 29.5 |
| `src/routes/department.routes.js` | 31.7 |
| `src/controllers/authController.js` | 32.03 |
| `src/controllers/holidayController.js` | 35.67 |
| `src/controllers/expenseController.js` | 36.4 |
| `src/controllers/ttsScheduleController.js` | 39.58 |
| `src/controllers/projectController.js` | 42.62 |
| `src/controllers/exportController.js` | 48.5 |
| `src/controllers/requestController.js` | 52.76 |
| `src/controllers/systemSettingController.js` | 54.46 |
| `src/services/requestWorkflowService.js` | 58.04 |
| `src/services/emailService.js` | 66.08 |
| `src/controllers/attendanceController.js` | 69.62 |
| `src/database/backup.js` | 73.91 |
| `src/middlewares/authMiddleware.js` | 76.19 |
| `src/utils/timesheetSymbol.js` | 81.81 |
| `src/app.js` | 81.86 |
| `src/controllers/timesheetLockController.js` | 84.31 |
| `src/routes/auth.routes.js` | 87.75 |
| `src/services/payrollTimesheetService.js` | 88.12 |
| `src/controllers/dashboardController.js` | 89.02 |
| `src/utils/attendanceCalculations.js` | 90.9 |
| `src/utils/requestTypes.js` | 90.97 |
| `src/utils/auditLogger.js` | 91.48 |
| `src/services/autoHealService.js` | 93.38 |
| `src/controllers/payrollTimesheetController.js` | 94.17 |
| `src/models/LeaveBalance.js` | 94.73 |
| `src/utils/payrollHours.js` | 99.23 |
| `src/middlewares/roleMiddleware.js` | 100 |
| `src/models/AdvanceFund.js` | 100 |
| `src/models/Announcement.js` | 100 |
| `src/models/Attendance.js` | 100 |
| `src/models/AttendanceAuditLog.js` | 100 |
| `src/models/AuditLog.js` | 100 |
| `src/models/Correction.js` | 100 |
| `src/models/Department.js` | 100 |
| `src/models/DeviceRegistry.js` | 100 |
| `src/models/DeviceSession.js` | 100 |
| `src/models/Expense.js` | 100 |
| `src/models/Holiday.js` | 100 |
| `src/models/Notification.js` | 100 |
| `src/models/OfficeLocation.js` | 100 |
| `src/models/PayrollTimesheetEntry.js` | 100 |
| `src/models/Project.js` | 100 |
| `src/models/Request.js` | 100 |
| `src/models/SystemSetting.js` | 100 |
| `src/models/TimesheetLock.js` | 100 |
| `src/models/TtsWeeklySchedule.js` | 100 |
| `src/models/User.js` | 100 |
| `src/routes/announcement.routes.js` | 100 |
| `src/routes/attendance.routes.js` | 100 |
| `src/routes/correction.routes.js` | 100 |
| `src/routes/dashboard.routes.js` | 100 |
| `src/routes/expense.routes.js` | 100 |
| `src/routes/export.routes.js` | 100 |
| `src/routes/fund.routes.js` | 100 |
| `src/routes/holiday.routes.js` | 100 |
| `src/routes/leave-balance.routes.js` | 100 |
| `src/routes/location.routes.js` | 100 |
| `src/routes/notification.routes.js` | 100 |
| `src/routes/payrollTimesheet.routes.js` | 100 |
| `src/routes/project.routes.js` | 100 |
| `src/routes/report.routes.js` | 100 |
| `src/routes/request.routes.js` | 100 |
| `src/routes/systemSetting.routes.js` | 100 |
| `src/routes/timesheetLock.routes.js` | 100 |
| `src/routes/ttsSchedule.routes.js` | 100 |
| `src/routes/user.routes.js` | 100 |
| `src/utils/employmentStatus.js` | 100 |
| `src/utils/haversine.js` | 100 |
| `src/utils/roleScope.js` | 100 |

## File thấp nhất cần ưu tiên viết test

- `src/controllers/reportController.js` — 7.91% lines
- `src/controllers/announcementController.js` — 10.81% lines
- `src/controllers/correctionController.js` — 15.84% lines
- `src/controllers/notificationController.js` — 17.9% lines
- `src/controllers/fundController.js` — 19.04% lines
- `src/controllers/leaveBalanceController.js` — 21.51% lines
- `src/controllers/locationController.js` — 26.66% lines
- `src/controllers/userController.js` — 29.5% lines
- `src/routes/department.routes.js` — 31.7% lines
- `src/controllers/authController.js` — 32.03% lines

## Cách chạy lại

```bash
cd server
npm run test:coverage
```
