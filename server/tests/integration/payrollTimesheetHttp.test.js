// tests/integration/payrollTimesheetHttp.test.js
// Kiểm thử HTTP (Supertest qua app, mock in-memory — KHÔNG chạm MongoDB thật) cho /api/payroll-timesheet:
// RBAC, validate dữ liệu ghi, khóa tháng 403, confirm-suggestions, xóa entry, xuất Excel.

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const app = require('../../src/app');
const User = require('../../src/models/User');
const Attendance = require('../../src/models/Attendance');
const SystemSetting = require('../../src/models/SystemSetting');
const Holiday = require('../../src/models/Holiday');
const TimesheetLock = require('../../src/models/TimesheetLock');
const PayrollTimesheetEntry = require('../../src/models/PayrollTimesheetEntry');
const AuditLog = require('../../src/models/AuditLog');

const JWT_SECRET = process.env.JWT_SECRET || 'et_office_jwt_secret_key_2026_super_secure_test_123456';

// Chain giả lập Mongoose Query (giống các suite HTTP lân cận)
const createChain = (data, onSessionCall) => {
  const chain = {
    session(sess) {
      chain._session = sess;
      if (typeof onSessionCall === 'function') onSessionCall(sess);
      return chain;
    },
    select() { return chain; },
    populate() { return chain; },
    sort() { return chain; },
    skip() { return chain; },
    limit() { return chain; },
    lean() { return Promise.resolve(data); },
    then(resolve, reject) { return Promise.resolve(data).then(resolve, reject); },
    catch(reject) { return Promise.resolve(data).catch(reject); },
  };
  return chain;
};

const token = user => jwt.sign(
  {
    userId: user._id,
    id: user._id,
    email: user.email,
    role: user.role,
    department_id: user.department_id,
    department_ids: user.department_ids,
  },
  JWT_SECRET,
  { expiresIn: '1h' }
);

const ADMIN = { _id: '507f1f77bcf86cd799439101', role: 'admin', full_name: 'Admin Tổng', email: 'admin@etoffice.vn', is_active: true };
const LEADER = { _id: '507f1f77bcf86cd799439102', role: 'leader', full_name: 'Trưởng Nhóm', email: 'leader@etoffice.vn', is_active: true };
const EMPLOYEE = { _id: '507f1f77bcf86cd799439103', role: 'employee', full_name: 'Nhân Viên', email: 'emp@etoffice.vn', is_active: true };
const EMPLOYEE2 = { _id: '507f1f77bcf86cd799439104', role: 'employee', full_name: 'Nhân Viên Hai', email: 'emp2@etoffice.vn', is_active: true };

const MONTH = 12;
const YEAR = 2026;

const buildUsers = () => [
  {
    _id: ADMIN._id, employee_code: 'NS-001', full_name: ADMIN.full_name, position: 'PGĐ',
    department_id: { name: 'Ban Giám đốc' }, department_ids: [], role: 'admin',
    employment_status: 'Đang làm việc', is_active: true, is_attendance_exempt: false,
  },
  {
    _id: EMPLOYEE._id, employee_code: 'NS-002', full_name: EMPLOYEE.full_name, position: 'KTS',
    department_id: { name: 'Kiến trúc' }, department_ids: [], role: 'employee',
    employment_status: 'Đang làm việc', is_active: true, is_attendance_exempt: false,
  },
  {
    _id: EMPLOYEE2._id, employee_code: 'NS-003', full_name: EMPLOYEE2.full_name, position: 'KTS',
    department_id: { name: 'Kiến trúc' }, department_ids: [], role: 'employee',
    employment_status: 'Đang làm việc', is_active: true, is_attendance_exempt: false,
  },
];

// 03/12/2026 (Thứ 5): làm 09:00–21:00 → T1 8h + gợi ý T2 2h
const buildAttendances = () => [
  {
    _id: 'att_001', user_id: EMPLOYEE._id, date: '2026-12-03',
    check_in_time: new Date('2026-12-03T09:00:00+07:00'),
    check_out_time: new Date('2026-12-03T21:00:00+07:00'),
    check_in_type: 'office', status: 'present', notes: null, work_units: 1, total_hours: 12, is_overnight: false,
  },
  {
    _id: 'att_002', user_id: EMPLOYEE2._id, date: '2026-12-03',
    check_in_time: new Date('2026-12-03T09:00:00+07:00'),
    check_out_time: new Date('2026-12-03T18:30:00+07:00'),
    check_in_type: 'wfh', status: 'present', notes: 'Work from home (WFH)', work_units: 1, total_hours: 8, is_overnight: false,
  },
];

async function runPayrollTimesheetHttpTests(assert) {
  console.log('\n🌐 [TEST SUITE: PAYROLL TIMESHEET T1–T5 HTTP & RBAC]');

  const origUserFind = User.find;
  const origUserFindOne = User.findOne;
  const origUserFindById = User.findById;
  const origAttFind = Attendance.find;
  const origSettingFindOne = SystemSetting.findOne;
  const origHolidayFind = Holiday.find;
  const origLockFind = TimesheetLock.find;
  const origLockFindOne = TimesheetLock.findOne;
  const origLockUpdateOne = TimesheetLock.updateOne;
  const origLockFindOneAndUpdate = TimesheetLock.findOneAndUpdate;
  const origEntryFind = PayrollTimesheetEntry.find;
  const origEntryFindOneAndUpdate = PayrollTimesheetEntry.findOneAndUpdate;
  const origEntryDeleteOne = PayrollTimesheetEntry.deleteOne;
  const origEntryBulkWrite = PayrollTimesheetEntry.bulkWrite;
  const origStartSession = mongoose.startSession;
  const origAuditCreate = AuditLog.create;

  // Middleware tiêm store in-memory: router con gắn TRƯỚC router /api/payroll-timesheet trong stack
  const injectRouter = express.Router();
  injectRouter.use((req, res, next) => {
    req.__payrollTest = true;
    req.__payrollLocks = lockStore;
    req.__payrollEntries = entryStore;
    if (!req.__payrollUsers) req.__payrollUsers = buildUsers();
    next();
  });
  app.use(injectRouter);
  // app.use chèn vào cuối stack -> chuyển router tiêm lên trước router payroll-timesheet
  const stack = app._router.stack;
  const injectedLayer = stack.pop();
  const payrollIndex = stack.findIndex(layer => layer.regexp
    && layer.regexp.source === '^\\/api\\/payroll-timesheet\\/?(?=\\/|$)');
  stack.splice(payrollIndex < 0 ? stack.length : payrollIndex, 0, injectedLayer);

  // Mảng sống: service đọc lại qua PayrollTimesheetEntry.find() nên bulkWrite/deleteOne cập nhật là thấy ngay
  const entryStore = [];
  const lockStore = [];


  User.find = () => createChain(buildUsers());
  User.findOne = query => createChain(
    buildUsers().find(user => String(user._id) === String(query?._id)) || null
  );
  User.findById = id => createChain(
    [ADMIN, LEADER, EMPLOYEE].find(user => String(user._id) === String(id?._id || id)) || null
  );
  Attendance.find = () => createChain(buildAttendances());
  SystemSetting.findOne = () => createChain({
    work_start_time: '09:00', work_end_time: '18:30',
    lunch_break_start: '12:30', lunch_break_end: '14:00',
  });
  Holiday.find = () => createChain([]);
  TimesheetLock.find = () => createChain(lockStore);
  // guardTimesheetLocksInTx dùng findOneAndUpdate/is_locked: trả null khi đã khóa (fail-closed)
  TimesheetLock.findOne = () => createChain(lockStore.find(l => l.is_locked) || null);
  TimesheetLock.updateOne = async () => ({ acknowledged: true });
  TimesheetLock.findOneAndUpdate = query => createChain(
    (query?.is_locked?.$ne === true) ? { guard_version: 1, is_locked: false } : null
  );

  PayrollTimesheetEntry.find = () => createChain(entryStore);
  PayrollTimesheetEntry.findOneAndUpdate = async (filter, update) => {
    const userStr = String(filter.user_id);
    let entry = entryStore.find(item => String(item.user_id) === userStr && item.date === filter.date);
    if (!entry) {
      entry = {
        _id: `entry_${entryStore.length + 1}`,
        user_id: filter.user_id,
        date: filter.date,
        t1: null, t2: null, t3: null, t4: null, t5: null, wfh_credit: null,
        note: '',
        ...update.$set,
      };
      entryStore.push(entry);
    } else {
      Object.assign(entry, update.$set);
    }
    return entry;
  };
  PayrollTimesheetEntry.deleteOne = async (filter) => {
    const before = entryStore.length;
    for (let index = entryStore.length - 1; index >= 0; index -= 1) {
      const item = entryStore[index];
      if (String(item.user_id) === String(filter.user_id) && item.date === filter.date) entryStore.splice(index, 1);
    }
    return { deletedCount: before - entryStore.length };
  };
  PayrollTimesheetEntry.bulkWrite = async (bulk) => {
    bulk.forEach(op => {
      const filter = op.updateOne.filter;
      if (!entryStore.some(item => String(item.user_id) === String(filter.user_id) && item.date === filter.date)) {
        const inserted = { _id: `entry_${entryStore.length + 1}` };
        Object.assign(inserted, op.updateOne.update.$setOnInsert);
        if (inserted.user_id && inserted.user_id._bsontype === 'ObjectId') {
          inserted.user_id = inserted.user_id.toHexString();
        }
        entryStore.push(inserted);
      }
    });
    return { upsertedCount: bulk.length };
  };

  // BE2-1: bắt audit ghi cùng transaction (strict) để assert old/new values
  const auditStore = [];
  AuditLog.create = async (doc) => { const one = Array.isArray(doc) ? doc[0] : doc; auditStore.push(one); return one; };

  mongoose.startSession = async () => ({
    startTransaction: async () => {},
    commitTransaction: async () => {},
    abortTransaction: async () => {},
    endSession: async () => {},
  });

  const adminToken = token(ADMIN);
  const leaderToken = token(LEADER);
  const employeeToken = token(EMPLOYEE);

  try {
    // --- RBAC ---
    const noToken = await request(app).get(`/api/payroll-timesheet?month=${MONTH}&year=${YEAR}`);
    assert(noToken.status === 401,
      'TC-PT-HTTP-01: GET /api/payroll-timesheet không có token trả 401');

    const leaderRead = await request(app).get(`/api/payroll-timesheet?month=${MONTH}&year=${YEAR}`)
      .set('Authorization', `Bearer ${leaderToken}`);
    assert(leaderRead.status === 403,
      'TC-PT-HTTP-02: Leader bị chặn 403 ở API chốt công T1–T5');

    const employeeRead = await request(app).get(`/api/payroll-timesheet?month=${MONTH}&year=${YEAR}`)
      .set('Authorization', `Bearer ${employeeToken}`);
    assert(employeeRead.status === 403,
      'TC-PT-HTTP-03: Nhân viên bị chặn 403 ở API chốt công T1–T5');

    const employeeWrite = await request(app).put('/api/payroll-timesheet/entry')
      .set('Authorization', `Bearer ${employeeToken}`)
      .send({ user_id: String(EMPLOYEE._id), date: '2026-12-03', t1: 8 });
    assert(employeeWrite.status === 403,
      'TC-PT-HTTP-04: Nhân viên không thể ghi xác nhận giờ công (403)');

    // --- GET dữ liệu ---
    const badMonth = await request(app).get('/api/payroll-timesheet?month=13&year=2026')
      .set('Authorization', `Bearer ${adminToken}`);
    assert(badMonth.status === 400,
      'TC-PT-HTTP-05: Tháng không hợp lệ trả 400');

    const payload = await request(app).get(`/api/payroll-timesheet?month=${MONTH}&year=${YEAR}`)
      .set('Authorization', `Bearer ${adminToken}`);
    const body = payload.body;
    const empRow = (body.summary || []).find(row => String(row.user_id) === String(EMPLOYEE._id)) || {};
    const empDays = (body.days || []).filter(day => String(day.user_id) === String(EMPLOYEE._id));
    const day03 = empDays.find(day => day.date === '2026-12-03') || {};

    assert(payload.status === 200 && body.month === MONTH && body.year === YEAR
      && body.windows?.work_start === '09:00' && body.windows?.ot?.[0] === '19:00'
      && body.windows?.night?.[0] === '22:00' && body.windows?.from_settings === true
      && body.standard_days > 0 && body.global_locked === false,
    'TC-PT-HTTP-06: GET trả đúng contract windows/standard_days/global_locked');

    assert(empRow.t1_hours === 8 && empRow.t2_hours === 0 && empRow.unconfirmed_days === 1
      && empRow.code === 'NS-002' && empRow.department_name === 'Kiến trúc',
    'TC-PT-HTTP-07: Tổng tháng — T1 8h, T2 chỉ là gợi ý (chưa xác nhận) nên chưa vào tổng, 1 ngày chưa xác nhận');

    assert(day03.suggested?.t1 === 8 && day03.suggested?.t2 === 2
      && day03.effective?.t1 === 8 && day03.effective?.t2 === 0
      && day03.entry === null && day03.weekday === 4 && day03.is_sunday === false
      && Array.isArray(day03.flags),
    'TC-PT-HTTP-08: Ngày 03/12 — gợi ý T1 8h + T2 2h; hiệu lực T2 = 0 vì Admin chưa xác nhận');

    const wfhRow = (body.summary || []).find(row => String(row.user_id) === String(EMPLOYEE2._id)) || {};
    const wfhDay = (body.days || []).find(day => String(day.user_id) === String(EMPLOYEE2._id) && day.date === '2026-12-03') || {};
    assert(wfhRow.wfh_days === 1 && wfhRow.wfh_credit === 0.5 && wfhRow.t1_hours === 0
      && wfhDay.kind === 'wfh' && wfhDay.effective?.wfh_credit === 0.5,
    'TC-PT-HTTP-09: Ngày WFH → 0 giờ T1–T5, wfh_credit 0,5, đúng cột WFH');

    const sundayDays = (body.days || []).filter(day => day.is_sunday);
    assert(sundayDays.every(day => day.weekday === 0),
      'TC-PT-HTTP-10: days[] chỉ chứa ngày T2–T7 và Chủ Nhật khi có dữ liệu');

    // --- PUT /entry: validate ---
    const invalidHour = await request(app).put('/api/payroll-timesheet/entry')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ user_id: String(EMPLOYEE._id), date: '2026-12-03', t1: 9 });
    assert(invalidHour.status === 400,
      'TC-PT-HTTP-11: T1 = 9 (vượt trần 8) bị từ chối 400');

    const invalidStep = await request(app).put('/api/payroll-timesheet/entry')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ user_id: String(EMPLOYEE._id), date: '2026-12-03', t2: 0.3 });
    assert(invalidStep.status === 400,
      'TC-PT-HTTP-12: Giờ sai bước 0,25 bị từ chối 400');

    const invalidDate = await request(app).put('/api/payroll-timesheet/entry')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ user_id: String(EMPLOYEE._id), date: '2026-02-30', t1: 8 });
    assert(invalidDate.status === 400,
      'TC-PT-HTTP-13: Ngày không tồn tại bị từ chối 400');

    const exemptUser = await request(app).put('/api/payroll-timesheet/entry')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ user_id: '507f1f77bcf86cd799439199', date: '2026-12-03', t1: 8 });
    assert(exemptUser.status === 400,
      'TC-PT-HTTP-14: Nhân sự không tồn tại/nghỉ việc/miễn chấm công bị từ chối 400');

    // --- PUT /entry: hợp lệ ---
    const saved = await request(app).put('/api/payroll-timesheet/entry')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        user_id: String(EMPLOYEE._id), date: '2026-12-03',
        t1: 8, t2: 2, t3: 0, t4: 0, t5: 0, note: 'QL xác nhận OT',
        role: 'employee', updated_by_name: 'giả mạo',
      });
    const savedEntry = saved.body.entry || {};
    assert(saved.status === 200 && savedEntry.t2 === 2 && savedEntry.note === 'QL xác nhận OT'
      && savedEntry.updated_by_name === ADMIN.full_name
      && !('role' in savedEntry),
    'TC-PT-HTTP-15: PUT /entry lưu đúng giờ, người xác nhận và bỏ qua field lạ');

    const afterSave = await request(app).get(`/api/payroll-timesheet?month=${MONTH}&year=${YEAR}`)
      .set('Authorization', `Bearer ${adminToken}`);
    const savedRow = (afterSave.body.summary || []).find(row => String(row.user_id) === String(EMPLOYEE._id)) || {};
    const savedDay = (afterSave.body.days || []).find(day => String(day.user_id) === String(EMPLOYEE._id) && day.date === '2026-12-03') || {};
    assert(savedRow.t2_hours === 2 && savedRow.unconfirmed_days === 0
      && savedDay.entry?.t2 === 2 && savedDay.effective?.t2 === 2,
    'TC-PT-HTTP-16: Sau khi lưu, giá trị hiệu lực T2 = 2 và không còn ngày chưa xác nhận');

    // --- DELETE /entry: trở về mặc định ---
    const removed = await request(app)
      .delete(`/api/payroll-timesheet/entry/${EMPLOYEE._id}/2026-12-03`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Xóa xác nhận để kiểm thử audit' });
    assert(removed.status === 200,
      'TC-PT-HTTP-17: DELETE /entry/:userId/:date trả 200');

    const afterDelete = await request(app).get(`/api/payroll-timesheet?month=${MONTH}&year=${YEAR}`)
      .set('Authorization', `Bearer ${adminToken}`);
    const restoredRow = (afterDelete.body.summary || []).find(row => String(row.user_id) === String(EMPLOYEE._id)) || {};
    const restoredDay = (afterDelete.body.days || []).find(day => String(day.user_id) === String(EMPLOYEE._id) && day.date === '2026-12-03') || {};
    assert(restoredRow.unconfirmed_days === 1 && restoredDay.entry === null,
    'TC-PT-HTTP-18: Xóa xác nhận → entry biến mất, ngày trở về giá trị tự động');

    // --- POST /confirm-suggestions ---
    const confirmAll = await request(app).post('/api/payroll-timesheet/confirm-suggestions')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ month: MONTH, year: YEAR });

    assert(confirmAll.status === 200 && confirmAll.body.created >= 1,
      'TC-PT-HTTP-19: confirm-suggestions tạo entry cho các ngày có gợi ý T2–T4');

    const afterConfirm = await request(app).get(`/api/payroll-timesheet?month=${MONTH}&year=${YEAR}`)
      .set('Authorization', `Bearer ${adminToken}`);
    const confirmedRow = (afterConfirm.body.summary || []).find(row => String(row.user_id) === String(EMPLOYEE._id)) || {};
    const confirmedDay = (afterConfirm.body.days || []).find(day => String(day.user_id) === String(EMPLOYEE._id) && day.date === '2026-12-03') || {};
    assert(confirmedRow.t2_hours === 2 && confirmedRow.unconfirmed_days === 0
      && confirmedDay.effective?.t2 === 2,
    'TC-PT-HTTP-20: Sau confirm, T2 hiệu lực = 2 và không còn ngày chưa xác nhận');

    const confirmAgain = await request(app).post('/api/payroll-timesheet/confirm-suggestions')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ month: MONTH, year: YEAR, user_id: String(EMPLOYEE._id) });
    assert(confirmAgain.status === 200 && confirmAgain.body.created === 0,
      'TC-PT-HTTP-21: confirm-suggestions không ghi đè ngày đã có entry (created = 0)');

    const confirmOneUser = await request(app).post('/api/payroll-timesheet/confirm-suggestions')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ month: MONTH, year: YEAR, user_id: String(EMPLOYEE2._id) });
    assert(confirmOneUser.status === 200,
      'TC-PT-HTTP-22: confirm-suggestions theo 1 nhân sự trả 200');

    // --- Khóa tháng → 403 ---
    lockStore.push({ user_id: null, month: MONTH, year: YEAR, is_locked: true });
    const lockedPut = await request(app).put('/api/payroll-timesheet/entry')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ user_id: String(EMPLOYEE._id), date: '2026-12-04', t1: 8 });
    assert(lockedPut.status === 403,
      'TC-PT-HTTP-23: Tháng đã chốt công (global lock) → PUT /entry trả 403');

    const lockedDelete = await request(app)
      .delete(`/api/payroll-timesheet/entry/${EMPLOYEE._id}/2026-12-03`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Xóa xác nhận để kiểm thử audit' });
    assert(lockedDelete.status === 403,
      'TC-PT-HTTP-24: Tháng đã chốt công → DELETE /entry trả 403');

    const lockedConfirm = await request(app).post('/api/payroll-timesheet/confirm-suggestions')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ month: MONTH, year: YEAR });
    assert(lockedConfirm.status === 403,
      'TC-PT-HTTP-25: Tháng đã chốt công → confirm-suggestions trả 403');

    const lockedRead = await request(app).get(`/api/payroll-timesheet?month=${MONTH}&year=${YEAR}`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert(lockedRead.status === 200 && lockedRead.body.global_locked === true
      && (lockedRead.body.summary || []).every(row => row.is_locked === true),
    'TC-PT-HTTP-26: Vẫn đọc được bảng công khi đã chốt, các dòng đánh dấu is_locked');
    lockStore.length = 0;

    // --- Khóa riêng theo nhân sự: chỉ chặn user đó, kể cả confirm-all ---
    const empEntryIndex = entryStore.findIndex(item => String(item.user_id) === String(EMPLOYEE._id) && item.date === '2026-12-03');
    if (empEntryIndex >= 0) entryStore.splice(empEntryIndex, 1);
    lockStore.push({ user_id: EMPLOYEE._id, month: MONTH, year: YEAR, is_locked: true });

    const personalLockedPut = await request(app).put('/api/payroll-timesheet/entry')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ user_id: String(EMPLOYEE._id), date: '2026-12-03', t1: 8 });
    assert(personalLockedPut.status === 403,
      'TC-PT-HTTP-25A: Khóa riêng nhân sự → PUT /entry của user đó trả 403');

    const otherUserPut = await request(app).put('/api/payroll-timesheet/entry')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ user_id: String(EMPLOYEE2._id), date: '2026-12-04', t1: 8 });
    assert(otherUserPut.status === 200,
      'TC-PT-HTTP-25B: Khóa riêng nhân sự khác không chặn PUT của user chưa khóa');

    const personalLockedDelete = await request(app)
      .delete(`/api/payroll-timesheet/entry/${EMPLOYEE._id}/2026-12-03`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Xóa xác nhận để kiểm thử audit' });
    assert(personalLockedDelete.status === 403,
      'TC-PT-HTTP-25C: Khóa riêng nhân sự → DELETE /entry trả 403');

    // Cho EMPLOYEE2 (chưa khóa) có ngày pending thật để phân biệt fail-all với ghi-lẻ:
    // nếu confirm-all ghi từng phần, entry của EMPLOYEE2 sẽ xuất hiện dù bị 403.
    const emp2EntryIndexEarly = entryStore.findIndex(item => String(item.user_id) === String(EMPLOYEE2._id) && item.date === '2026-12-04');
    if (emp2EntryIndexEarly >= 0) entryStore.splice(emp2EntryIndexEarly, 1);
    const prevAttFindFor25D = Attendance.find;
    Attendance.find = () => createChain([
      ...buildAttendances(),
      {
        _id: 'att_025d', user_id: EMPLOYEE2._id, date: '2026-12-04',
        check_in_time: new Date('2026-12-04T09:00:00+07:00'),
        check_out_time: new Date('2026-12-04T21:00:00+07:00'),
        check_in_type: 'office', status: 'present', notes: null, work_units: 1, total_hours: 12, is_overnight: false,
      },
    ]);
    const personalLockedConfirm = await request(app).post('/api/payroll-timesheet/confirm-suggestions')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ month: MONTH, year: YEAR });
    Attendance.find = prevAttFindFor25D;
    assert(personalLockedConfirm.status === 403
      && !entryStore.some(item => String(item.user_id) === String(EMPLOYEE._id) && item.date === '2026-12-03')
      && !entryStore.some(item => String(item.user_id) === String(EMPLOYEE2._id) && item.date === '2026-12-04'),
    'TC-PT-HTTP-25D: confirm-all khóa riêng → 403 fail-all: không ghi cả user đã khóa lẫn user chưa khóa có pending');

    lockStore.length = 0;
    const emp2EntryIndex = entryStore.findIndex(item => String(item.user_id) === String(EMPLOYEE2._id) && item.date === '2026-12-04');
    if (emp2EntryIndex >= 0) entryStore.splice(emp2EntryIndex, 1);
    const restoredConfirm = await request(app).post('/api/payroll-timesheet/confirm-suggestions')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ month: MONTH, year: YEAR });
    assert(restoredConfirm.status === 200 && restoredConfirm.body.created >= 1,
      'TC-PT-HTTP-25E: Mở khóa → confirm-all ghi lại bình thường');

    // --- Export Excel ---
    const exported = await request(app).get(`/api/payroll-timesheet/export?month=${MONTH}&year=${YEAR}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .buffer(true)
      .parse((res, callback) => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });
    assert(exported.status === 200
      && /application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet/.test(exported.headers['content-type'])
      && exported.body.length > 1000
      && exported.body.slice(0, 2).toString('hex') === '504b',
    'TC-PT-HTTP-27: GET /export trả Excel đúng content-type (PK zip, > 1KB)');

    const exportNoToken = await request(app).get(`/api/payroll-timesheet/export?month=${MONTH}&year=${YEAR}`);
    assert(exportNoToken.status === 401,
      'TC-PT-HTTP-28: Không token không xuất được Excel (401)');

    const exportEmployee = await request(app).get(`/api/payroll-timesheet/export?month=${MONTH}&year=${YEAR}`)
      .set('Authorization', `Bearer ${employeeToken}`);
    assert(exportEmployee.status === 403,
      'TC-PT-HTTP-29: Nhân viên không xuất được Excel (403)');

    // Đối chiếu nội dung Excel với API (cùng nguồn buildMonthPayload)
    const ExcelJS = require('exceljs');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(exported.body);
    const sheet = workbook.getWorksheet('Chốt công T1-T5');
    const headerRow = sheet.getRow(1);
    const totalText = sheet.getColumn(2).values.join('|');
  const footnoteText = sheet.getColumn(1).values.join('|');
    assert(sheet.rowCount > 3
      && headerRow.getCell(1).value === 'STT'
      && headerRow.getCell(7).value === 'T1 (giờ)'
      && headerRow.getCell(26).value === 'Chưa xác nhận (ngày)'
      && totalText.includes('TỔNG CỘNG')
      && footnoteText.includes('Ghi chú 3: T2–T4 chỉ tính sau khi Admin xác nhận'),
    'TC-PT-HTTP-30: Sheet Excel có tiêu đề tiếng Việt đủ cột, dòng TỔNG CỘNG và 3 dòng chú thích');

    // --- BE2-1 audit atomic (mock): PUT ghi old/new, DELETE bắt buộc reason ---
    const auditBefore = auditStore.length;
    const putAudit1 = await request(app).put('/api/payroll-timesheet/entry')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ user_id: String(EMPLOYEE._id), date: '2026-12-05', t2: 2 });
    const putAudit2 = await request(app).put('/api/payroll-timesheet/entry')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ user_id: String(EMPLOYEE._id), date: '2026-12-05', t2: 3 });
    const upsertAudits = auditStore.slice(auditBefore).filter(a => a.action === 'PAYROLL_ENTRY_UPSERT');
    assert(putAudit1.status === 200 && putAudit2.status === 200
      && upsertAudits.length === 2
      && upsertAudits[0].old_values === null && upsertAudits[0].new_values.t2 === 2
      && upsertAudits[1].old_values.t2 === 2 && upsertAudits[1].new_values.t2 === 3
      && String(upsertAudits[1].performed_by) === String(ADMIN._id)
      && upsertAudits[1].target_id != null,
    'TC-PT-HTTP-31: PUT /entry ghi audit PAYROLL_ENTRY_UPSERT old/new (t2 2->3) cùng performed_by',
    JSON.stringify({ s1: putAudit1.status, s2: putAudit2.status, upsertAudits }));

    const delNoReason = await request(app)
      .delete(`/api/payroll-timesheet/entry/${EMPLOYEE._id}/2026-12-05`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert(delNoReason.status === 400
      && entryStore.some(item => String(item.user_id) === String(EMPLOYEE._id) && item.date === '2026-12-05'),
    'TC-PT-HTTP-32: DELETE /entry không reason -> 400, entry còn nguyên');

    const delAuditBefore = auditStore.length;
    const delWithReason = await request(app)
      .delete(`/api/payroll-timesheet/entry/${EMPLOYEE._id}/2026-12-05`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Nhập nhầm giờ OT' });
    const delAudits = auditStore.slice(delAuditBefore).filter(a => a.action === 'PAYROLL_ENTRY_DELETE');
    assert(delWithReason.status === 200 && delAudits.length === 1
      && delAudits[0].old_values.t2 === 3
      && delAudits[0].new_values.reason === 'Nhập nhầm giờ OT' && delAudits[0].new_values.deleted === true
      && !entryStore.some(item => String(item.user_id) === String(EMPLOYEE._id) && item.date === '2026-12-05'),
    'TC-PT-HTTP-33: DELETE /entry có reason -> 200 + audit PAYROLL_ENTRY_DELETE kèm old/reason');
  } finally {
    User.find = origUserFind;
    User.findOne = origUserFindOne;
    User.findById = origUserFindById;
    Attendance.find = origAttFind;
    SystemSetting.findOne = origSettingFindOne;
    Holiday.find = origHolidayFind;
    TimesheetLock.find = origLockFind;
    TimesheetLock.findOne = origLockFindOne;
    TimesheetLock.updateOne = origLockUpdateOne;
    TimesheetLock.findOneAndUpdate = origLockFindOneAndUpdate;
    PayrollTimesheetEntry.find = origEntryFind;
    PayrollTimesheetEntry.findOneAndUpdate = origEntryFindOneAndUpdate;
    PayrollTimesheetEntry.deleteOne = origEntryDeleteOne;
    PayrollTimesheetEntry.bulkWrite = origEntryBulkWrite;
    mongoose.startSession = origStartSession;
    AuditLog.create = origAuditCreate;
    const layerIndex = app._router.stack.indexOf(injectedLayer);
    if (layerIndex >= 0) app._router.stack.splice(layerIndex, 1);
  }
}

module.exports = runPayrollTimesheetHttpTests;