// tests/integration/timesheetLockGuard.test.js
// Kiểm thử BE-2/BE-3/SE-2 (mock in-memory, KHÔNG chạm MongoDB thật):
// duyệt đính chính tháng đã khóa -> 403 + Attendance nguyên vẹn;
// verifyFlagged tháng đã khóa -> 403 mọi action, không mutation/trust device;
// ca rejected/pending_review -> tổng công report/payroll = 0 cho ca đó.

const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../../src/app');
const Correction = require('../../src/models/Correction');
const Attendance = require('../../src/models/Attendance');
const User = require('../../src/models/User');
const Request = require('../../src/models/Request');
const TimesheetLock = require('../../src/models/TimesheetLock');
const DeviceSession = require('../../src/models/DeviceSession');
const DeviceRegistry = require('../../src/models/DeviceRegistry');
const AttendanceAuditLog = require('../../src/models/AttendanceAuditLog');
const AuditLog = require('../../src/models/AuditLog');
const Holiday = require('../../src/models/Holiday');
const SystemSetting = require('../../src/models/SystemSetting');
const PayrollTimesheetEntry = require('../../src/models/PayrollTimesheetEntry');
const { buildMonthPayload } = require('../../src/services/payrollTimesheetService');

const JWT_SECRET = process.env.JWT_SECRET || 'et_office_jwt_secret_key_2026_super_secure_test_123456';

const createChain = (data) => {
  const chain = {
    session() { return chain; },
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
  { userId: user._id, id: user._id, email: user.email, role: user.role, department_id: user.department_id, department_ids: user.department_ids },
  JWT_SECRET,
  { expiresIn: '1h' }
);

const ADMIN = { _id: '507f1f77bcf86cd799439101', role: 'admin', full_name: 'Admin Tổng', email: 'admin@etoffice.vn', is_active: true };
const EMP = { _id: '507f1f77bcf86cd799439103', role: 'employee', full_name: 'Nhân Viên', email: 'emp@etoffice.vn', is_active: true };
const EMP_ID = EMP._id;

const lockStore = [];

const findLockForQuery = (query) => lockStore.find(lock => lock.month === query?.month
  && lock.year === query?.year
  && (lock.user_id === null || String(lock.user_id) === String(query?.user_id)));

async function runTimesheetLockGuardTests(assert) {
  console.log('\n🌐 [TEST SUITE: TIMESHEET LOCK GUARD BE-2/BE-3 + SE-2 WORK TOTALS]');

  const orig = {
    correctionFindOne: Correction.findOne,
    correctionFindOneAndUpdate: Correction.findOneAndUpdate,
    attFind: Attendance.find,
    attFindOne: Attendance.findOne,
    attFindById: Attendance.findById,
    attFindByIdAndDelete: Attendance.findByIdAndDelete,
    attCreate: Attendance.create,
    userFind: User.find,
    userFindById: User.findById,
    requestFind: Request.find,
    lockFind: TimesheetLock.find,
    lockFindOne: TimesheetLock.findOne,
    lockUpdateOne: TimesheetLock.updateOne,
    lockFindOneAndUpdate: TimesheetLock.findOneAndUpdate,
    deviceSessionFOU: DeviceSession.findOneAndUpdate,
    deviceRegistryDeleteMany: DeviceRegistry.deleteMany,
    attAuditCreate: AttendanceAuditLog.create,
    auditCreate: AuditLog.create,
    holidayFind: Holiday.find,
    holidayFindOne: Holiday.findOne,
    settingFindOne: SystemSetting.findOne,
    entryFind: PayrollTimesheetEntry.find,
  };

  TimesheetLock.find = () => createChain(lockStore);
  TimesheetLock.updateOne = async () => ({ acknowledged: true });
  TimesheetLock.findOne = (query) => {
    const hit = lockStore.find(lock => lock.is_locked
      && lock.month === query?.month && lock.year === query?.year
      && (lock.user_id === null || String(lock.user_id) === String(query?.$or?.[1]?.user_id)));
    return createChain(hit || null);
  };
  TimesheetLock.findOneAndUpdate = (query) => {
    const hit = findLockForQuery(query);
    return createChain(hit && hit.is_locked ? null : { is_locked: false, guard_version: 1 });
  };
  AuditLog.create = async () => ({});
  // B1: approveCorrection đọc SystemSetting như checkout; null -> fallback mặc định quy chế
  SystemSetting.findOne = () => createChain(null);
  // approveCorrection tra Holiday theo ngày để tính work_units lễ; mock null = không phải ngày lễ
  Holiday.findOne = () => createChain(null);
  User.findById = id => createChain(
    String(id?._id || id) === String(ADMIN._id) ? ADMIN : { ...EMP, full_name: 'Nhân Viên' }
  );

  const adminToken = token(ADMIN);

  try {
    // ---------- BE-2: approveCorrection trong tháng đã khóa ----------
    const corrStore = {
      _id: 'corr_lock_01', user_id: EMP_ID, date: '2026-12-03', status: 'pending',
      proposed_check_in: new Date('2026-12-03T09:00:00+07:00'),
      proposed_check_out: new Date('2026-12-03T20:00:00+07:00'),
      reason: 'Quên checkout',
    };
    const attOriginalOut = new Date('2026-12-03T18:00:00+07:00');
    const attStore = {
      _id: 'att_corr_01', user_id: EMP_ID, date: '2026-12-03',
      check_in_time: new Date('2026-12-03T09:00:00+07:00'),
      check_out_time: attOriginalOut, total_hours: 8, notes: '',
      save: async function () { return this; },
    };

    Correction.findOne = () => createChain(corrStore.status === 'pending' ? { ...corrStore } : null);
    Correction.findOneAndUpdate = async (filter, update) => {
      if (corrStore.status !== 'pending') return null;
      Object.assign(corrStore, update.$set);
      return corrStore;
    };
    Attendance.findOne = () => createChain(attStore);
    Attendance.create = async (payload) => ({ ...payload, save: async function () { return this; } });

    lockStore.push({ month: 12, year: 2026, user_id: EMP_ID, is_locked: true });
    const corrLocked = await request(app).put(`/api/corrections/${corrStore._id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`).send({ reviewer_note: 'ok' });
    assert(corrLocked.status === 403 && corrStore.status === 'pending'
      && attStore.total_hours === 8 && attStore.check_out_time.getTime() === attOriginalOut.getTime(),
    'TC-LOCK-BE2-01: Duyệt đính chính tháng đã khóa riêng → 403, Correction vẫn pending, Attendance nguyên vẹn');

    lockStore.length = 0;
    const corrOk = await request(app).put(`/api/corrections/${corrStore._id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`).send({ reviewer_note: 'ok' });
    // 09:00-20:00 = 11h thô; trừ trưa 12:30-14:00 (1,5h) qua calculateAttendanceMetrics = 9,5h
    assert(corrOk.status === 200 && corrStore.status === 'approved' && attStore.total_hours === 9.5,
    'TC-LOCK-BE2-02: Mở khóa → duyệt 200, total_hours theo metrics (trừ trưa 12:30-14:00) = 9,5 thay vì 11 thô');

    // ---------- BE-3: verifyFlagged trong tháng đã khóa ----------
    let flagSaved = false;
    let trustCalled = false;
    let deleteCalled = false;
    const flagAtt = {
      _id: 'att_flag_01', user_id: EMP_ID, date: '2026-12-03',
      verification_status: 'pending_review', is_flagged: true,
      check_in_time: new Date('2026-12-03T09:00:00+07:00'), check_out_time: new Date('2026-12-03T18:30:00+07:00'),
      hardware_uuid: 'hw-lock-01', notes: '',
      save: async function () { flagSaved = true; return this; },
    };
    Attendance.findById = () => createChain(flagAtt);
    Attendance.findByIdAndDelete = async () => { deleteCalled = true; return flagAtt; };
    DeviceSession.findOneAndUpdate = async () => { trustCalled = true; return {}; };
    DeviceRegistry.deleteMany = async () => ({ deletedCount: 0 });
    AttendanceAuditLog.create = async () => ({});

    lockStore.push({ month: 12, year: 2026, user_id: null, is_locked: true });
    for (const action of ['approve', 'reject', 'revert', 'delete']) {
      flagSaved = false; trustCalled = false; deleteCalled = false;
      const beforeStatus = flagAtt.verification_status;
      const res = await request(app).put(`/api/attendance/flagged/verify/${flagAtt._id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ action, reviewer_note: 'x' });
      assert(res.status === 403 && flagAtt.verification_status === beforeStatus
        && !flagSaved && !trustCalled && !deleteCalled,
      `TC-LOCK-BE3-${action}: verifyFlagged action=${action} tháng khóa toàn cục → 403, không save/trust/xóa`);
    }

    lockStore.length = 0;
    const flagOk = await request(app).put(`/api/attendance/flagged/verify/${flagAtt._id}`)
      .set('Authorization', `Bearer ${adminToken}`).send({ action: 'approve' });
    assert(flagOk.status === 200 && flagAtt.verification_status === 'approved' && trustCalled,
    'TC-LOCK-BE3-OK: Mở khóa → verify approve 200 và trust device như cũ');

    // ---------- SE-2: ca rejected/pending_review không vào tổng công ----------
    const empUser = {
      _id: EMP_ID, full_name: EMP.full_name, email: EMP.email,
      department_id: { name: 'Kiến trúc' }, department_ids: [],
      employment_status: 'Đang làm việc', is_active: true, is_attendance_exempt: false,
    };
    const reportRecords = [
      { _id: 'r1', user_id: EMP_ID, date: '2026-12-03', verification_status: 'approved', total_hours: 8, ot_hours: 2, ot_status: 'approved', work_units: 1, is_late: false, late_minutes: 0 },
      { _id: 'r2', user_id: EMP_ID, date: '2026-12-04', verification_status: 'rejected', total_hours: 8, ot_hours: 0, ot_status: 'none', work_units: 1, is_late: false, late_minutes: 0 },
      { _id: 'r3', user_id: EMP_ID, date: '2026-12-05', verification_status: 'pending_review', total_hours: 8, ot_hours: 0, ot_status: 'none', work_units: 1, is_late: false, late_minutes: 0 },
    ];
    User.find = () => createChain([empUser]);
    Attendance.find = () => createChain(reportRecords);
    Request.find = () => createChain([]);

    const monthly = await request(app).get('/api/reports/monthly?month=12&year=2026')
      .set('Authorization', `Bearer ${adminToken}`);
    const monthlyRow = (monthly.body.report || [])[0] || {};
    assert(monthly.status === 200 && monthlyRow.total_hours === 8 && monthlyRow.total_days === 1
      && monthlyRow.total_work_units === 1 && monthlyRow.ot_hours === 2,
    'TC-SE2-01: monthly chỉ tính ca approved (8h/1 ngày/1 công/2 OT); rejected+pending_review = 0');

    const payroll = await request(app).get('/api/reports/payroll?month=12&year=2026')
      .set('Authorization', `Bearer ${adminToken}`);
    const payrollRow = (payroll.body.payroll || [])[0] || {};
    assert(payroll.status === 200 && payrollRow.present_days === 1 && payrollRow.total_work_days === 1.4,
    'TC-SE2-02: payroll report chỉ tính ca approved: 1 ngày công + OT quy đổi 0,4 = 1,4');

    // SE-2 ở payroll-timesheet service: ca rejected có OT gợi ý cũng không sinh T1/T2
    Attendance.find = () => createChain([
      {
        _id: 'px1', user_id: EMP_ID, date: '2026-12-03',
        check_in_time: new Date('2026-12-03T09:00:00+07:00'),
        check_out_time: new Date('2026-12-03T21:00:00+07:00'),
        check_in_type: 'office', status: 'present', notes: null, work_units: 1,
        total_hours: 12, is_overnight: false, verification_status: 'rejected',
      },
    ]);
    SystemSetting.findOne = () => createChain({
      work_start_time: '09:00', work_end_time: '18:30', lunch_break_start: '12:30', lunch_break_end: '14:00',
    });
    Holiday.find = () => createChain([]);
    PayrollTimesheetEntry.find = () => createChain([]);
    const payload = await buildMonthPayload(
      { month: 12, year: 2026 },
      { lockRows: [], entryRows: [], userRows: [empUser] }
    );
    const empSummary = (payload.summary || [])[0] || {};
    assert(empSummary.t1_hours === 0 && empSummary.t2_hours === 0 && empSummary.paid_days_reference === 0,
    'TC-SE2-03: payroll-timesheet service loại ca rejected khỏi gợi ý T1/T2 và tổng tham chiếu');

    // ---------- B2/SE-2: export Excel loại ca rejected khỏi ngày công ----------
    User.find = () => createChain([{
      ...empUser, employee_code: 'NS-002', position: 'KTS', role: 'employee', phone: null,
    }]);
    Attendance.find = () => createChain([
      {
        _id: 'ex1', user_id: EMP_ID, date: '2026-12-03', verification_status: 'approved',
        check_in_time: new Date('2026-12-03T09:00:00+07:00'), check_out_time: new Date('2026-12-03T18:30:00+07:00'),
        check_in_type: 'office', status: 'present', total_hours: 8, ot_hours: 0, ot_status: 'none',
        work_units: 1, is_late: false, is_early_leave: false, notes: null,
      },
      {
        _id: 'ex2', user_id: EMP_ID, date: '2026-12-04', verification_status: 'rejected',
        check_in_time: new Date('2026-12-04T09:00:00+07:00'), check_out_time: new Date('2026-12-04T18:30:00+07:00'),
        check_in_type: 'office', status: 'present', total_hours: 8, ot_hours: 0, ot_status: 'none',
        work_units: 1, is_late: false, is_early_leave: false, notes: null,
      },
    ]);

    const exported = await request(app).get('/api/export/excel?month=12&year=2026')
      .set('Authorization', `Bearer ${adminToken}`)
      .buffer(true)
      .parse((res, callback) => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });
    const ExcelJS = require('exceljs');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(exported.body);
    const sheet = workbook.getWorksheet('Chấm Công ET_Staff');
    let empRow = null;
    if (sheet) {
      sheet.eachRow(row => { if (String(row.getCell(2).value) === EMP.full_name) empRow = row; });
    }
    // Cột: 2=NHÂN SỰ, 4=NLV tại VP, ngày 01 bắt đầu cột 15 -> 03=cột 17, 04=cột 18
    assert(exported.status === 200 && Boolean(empRow)
      && empRow.getCell(17).value === 'x'
      && Number(empRow.getCell(4).value) === 1
      && empRow.getCell(18).value !== 'x',
    'TC-SE2-04: Export Excel — ca rejected 04/12 không thành ngày công (03=x, NLV=1, 04 trống)');
  } finally {
    lockStore.length = 0;
    Correction.findOne = orig.correctionFindOne;
    Correction.findOneAndUpdate = orig.correctionFindOneAndUpdate;
    Attendance.find = orig.attFind;
    Attendance.findOne = orig.attFindOne;
    Attendance.findById = orig.attFindById;
    Attendance.findByIdAndDelete = orig.attFindByIdAndDelete;
    Attendance.create = orig.attCreate;
    User.find = orig.userFind;
    User.findById = orig.userFindById;
    Request.find = orig.requestFind;
    TimesheetLock.find = orig.lockFind;
    TimesheetLock.findOne = orig.lockFindOne;
    TimesheetLock.updateOne = orig.lockUpdateOne;
    TimesheetLock.findOneAndUpdate = orig.lockFindOneAndUpdate;
    DeviceSession.findOneAndUpdate = orig.deviceSessionFOU;
    DeviceRegistry.deleteMany = orig.deviceRegistryDeleteMany;
    AttendanceAuditLog.create = orig.attAuditCreate;
    AuditLog.create = orig.auditCreate;
    Holiday.find = orig.holidayFind;
    Holiday.findOne = orig.holidayFindOne;
    SystemSetting.findOne = orig.settingFindOne;
    PayrollTimesheetEntry.find = orig.entryFind;
  }
}

module.exports = runTimesheetLockGuardTests;
