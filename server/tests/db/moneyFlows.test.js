// tests/db/moneyFlows.test.js — QA-4 (đợt 2): E2E DB thật cho 3 luồng tiền.
//
// CHẠY RIÊNG (ngoài runner mặc định, xem README.md cùng thư mục):
//   node tests/db/moneyFlows.test.js        // đợt chuẩn bị: chưa chạy được (thiếu devDep)
//   npm run test:db                         // sau unlock (script được thêm khi task-1 xong)
//
// Kịch bản:
//  a. Duyệt đơn nghỉ phép -> trừ phép đúng một lần; ép lỗi lúc save LeaveBalance trong
//     transaction -> rollback toàn vẹn (đơn vẫn pending, số phép nguyên vẹn).
//  b. Chốt công: insert trùng {user_id,date} dính duplicate-key; ghi entry vào tháng
//     đã khóa bị chặn 403.
//  c. Auto-heal: ca chưa checkout được khép tạm bằng conditional update trên DB thật,
//     đúng 1 đơn forgot_checkout gắn source_attendance_id, gọi lại không sinh trùng.

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'et_office_jwt_secret_key_2026_super_secure_test_123456';

const request = require('supertest');
const harness = require('./harness');

const app = require('../../src/app');
const Attendance = require('../../src/models/Attendance');
const Request = require('../../src/models/Request');
const LeaveBalance = require('../../src/models/LeaveBalance');
const PayrollTimesheetEntry = require('../../src/models/PayrollTimesheetEntry');
const TimesheetLock = require('../../src/models/TimesheetLock');
const AuditLog = require('../../src/models/AuditLog');
const AttendanceAuditLog = require('../../src/models/AttendanceAuditLog');
const SystemSetting = require('../../src/models/SystemSetting');
const { healUnclosedShiftForCheckin } = require('../../src/controllers/attendanceController');

let passed = 0;
let failed = 0;
function assert(cond, name, details = '') {
  if (cond) { passed++; console.log(`  ✓ [PASS] ${name} ${details}`); }
  else { failed++; console.error(`  ✗ [FAIL] ${name} ${details}`); }
}

const MON1 = '2026-12-07'; // Thứ 2
const TUE1 = '2026-12-08';
const MON2 = '2026-12-14';
const TUE2 = '2026-12-15';

async function seedPendingLeave(employeeId, start, end) {
  return Request.create({
    user_id: employeeId, type: 'annual_leave',
    start_date: start, end_date: end, reason: 'QA-4 DB test', status: 'pending',
  });
}

async function scenarioApproveHappyPath() {
  console.log('\n[QA-4a] Duyệt đơn -> trừ phép + sinh bản ghi nghỉ');
  await harness.clearDb();
  const { admin, employee, adminToken } = await harness.seedBase();
  const reqDoc = await seedPendingLeave(employee._id, MON1, TUE1);

  const res = await request(app)
    .put(`/api/requests/${reqDoc._id}/approve`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({});
  assert(res.status === 200, 'QA4-A1: approve trả 200', `status=${res.status} body=${JSON.stringify(res.body).slice(0, 200)}`);

  const afterReq = await Request.findById(reqDoc._id).lean();
  assert(afterReq && afterReq.status === 'approved', 'QA4-A2: đơn chuyển approved thật trong DB');

  const bal = await LeaveBalance.findOne({ user_id: employee._id, year: 2026 }).lean();
  assert(bal && bal.annual_leave_used === 5, 'QA4-A3: annual_leave_used 3 -> 5 (trừ đúng 2 ngày, không hơn không kém)', `used=${bal && bal.annual_leave_used}`);

  const atts = await Attendance.find({ user_id: employee._id, date: { $in: [MON1, TUE1] } }).lean();
  assert(atts.length >= 1, 'QA4-A4: đã sinh bản ghi Attendance cho ngày nghỉ', `count=${atts.length}`);
}

async function scenarioApproveRollback() {
  console.log('\n[QA-4b] Ép lỗi trong transaction -> rollback toàn vẹn');
  await harness.clearDb();
  const { employee, adminToken } = await harness.seedBase();
  const reqDoc = await seedPendingLeave(employee._id, MON2, TUE2);

  // Ép lỗi đúng điểm ghi LeaveBalance TRONG transaction (bal.save({session}) trong
  // deductLeaveOnApproval). Patch prototype + khôi phục trong finally; mọi thao tác
  // còn lại trong luồng duyệt vẫn là transaction thật trên MongoMemoryReplSet.
  const origSave = LeaveBalance.prototype.save;
  LeaveBalance.prototype.save = function (opts) {
    if (opts && opts.session) return Promise.reject(new Error('QA-4 injected fault'));
    return origSave.call(this, opts);
  };
  let res;
  try {
    res = await request(app)
      .put(`/api/requests/${reqDoc._id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
  } finally {
    LeaveBalance.prototype.save = origSave;
  }
  assert(res.status !== 200, 'QA4-B1: approve lỗi khi bước trừ phép lỗi trong tx', `status=${res.status}`);

  const afterReq = await Request.findById(reqDoc._id).lean();
  assert(afterReq && afterReq.status === 'pending', 'QA4-B2: rollback — đơn vẫn pending, không kẹt approved');

  const bal = await LeaveBalance.findOne({ user_id: employee._id, year: 2026 }).lean();
  assert(bal && bal.annual_leave_used === 3, 'QA4-B3: rollback — số phép nguyên vẹn (used=3)', `used=${bal && bal.annual_leave_used}`);
}

async function scenarioPayrollUniqueAndLock() {
  console.log('\n[QA-4c] Chốt công: unique {user_id,date} + khóa tháng chặn ghi');
  await harness.clearDb();
  const { admin, employee, adminToken } = await harness.seedBase();

  await PayrollTimesheetEntry.create({ user_id: employee._id, date: MON1, t1: 8 });
  let dupErr = null;
  try {
    await PayrollTimesheetEntry.create({ user_id: employee._id, date: MON1, t1: 7 });
  } catch (e) { dupErr = e; }
  assert(dupErr && dupErr.code === 11000, 'QA4-C1: insert trùng {user_id,date} dính duplicate-key 11000', dupErr ? `code=${dupErr.code}` : 'không lỗi');

  await TimesheetLock.create({ month: 12, year: 2026, user_id: null, is_locked: true, locked_by: admin._id, locked_by_name: admin.full_name });
  const res = await request(app)
    .put('/api/payroll-timesheet/entry')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ user_id: String(employee._id), date: MON1, t1: 8, t2: 0, t3: 0, t4: 0, t5: 0 });
  assert(res.status === 403, 'QA4-C2: ghi entry vào tháng đã khóa bị chặn 403', `status=${res.status} body=${JSON.stringify(res.body).slice(0, 200)}`);

  const entry = await PayrollTimesheetEntry.findOne({ user_id: employee._id, date: MON1 }).lean();
  assert(entry && entry.t1 === 8, 'QA4-C3: entry gốc không bị ghi đè bởi request bị chặn', `t1=${entry && entry.t1}`);
}

async function scenarioAutoHeal() {
  console.log('\n[QA-4d] Auto-heal ca chưa khép trên DB thật');
  await harness.clearDb();
  const { employee } = await harness.seedBase();

  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000)
    .toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });
  const openShift = await Attendance.create({
    user_id: employee._id,
    date: yesterday,
    check_in_time: new Date(`${yesterday}T08:00:00+07:00`),
    check_in_type: 'office',
    check_out_time: null,
  });
  const healNow = new Date(`${yesterday}T18:30:00+07:00`);

  const outcome = await healUnclosedShiftForCheckin(openShift, healNow);
  assert(outcome === 'healed', 'QA4-D1: heal trả healed', `outcome=${outcome}`);

  const after = await Attendance.findById(openShift._id).lean();
  assert(after && after.check_out_time, 'QA4-D2: ca đã được khép trong DB (check_out_time != null)', after && String(after.check_out_time));
  assert(after && after.auto_checkout === true, 'QA4-D3: cờ auto_checkout=true trong DB', after && String(after.auto_checkout));

  const healReqs = await Request.find({ source_attendance_id: openShift._id, type: 'forgot_checkout' }).lean();
  assert(healReqs.length === 1, 'QA4-D4: đúng 1 đơn auto-heal gắn source_attendance_id', `count=${healReqs.length}`);

  await healUnclosedShiftForCheckin(after, healNow);
  const healReqs2 = await Request.find({ source_attendance_id: openShift._id, type: 'forgot_checkout' }).lean();
  assert(healReqs2.length === 1, 'QA4-D5: gọi heal lần 2 không sinh đơn trùng', `count=${healReqs2.length}`);
}


async function scenarioAuditAtomic() {
  console.log('\n[QA-4e] Audit nguyên tử cùng transaction (BE2-1/OP-4/OP-5)');
  await harness.clearDb();
  // Harness khong sync/clear 2 collection audit — xoa tay de co lap kich ban
  await AuditLog.deleteMany({});
  await AttendanceAuditLog.deleteMany({});
  const { admin, employee, adminToken } = await harness.seedBase();

  const putEntry = (body) => request(app)
    .put('/api/payroll-timesheet/entry')
    .set('Authorization', `Bearer ${adminToken}`)
    .send(body);
  const auditsOf = (action) => AuditLog.find({ action }).sort({ created_at: 1 }).lean();

  // E1/E2 (OP-4): PUT ghi audit old/new thật trong DB
  const put1 = await putEntry({ user_id: String(employee._id), date: MON1, t2: 2 });
  assert(put1.status === 200, 'QA4-E1: PUT entry t2=2 trả 200', `status=${put1.status}`);
  const put2 = await putEntry({ user_id: String(employee._id), date: MON1, t2: 3 });
  assert(put2.status === 200, 'QA4-E2: PUT entry t2=3 trả 200', `status=${put2.status}`);

  const upserts = await auditsOf('PAYROLL_ENTRY_UPSERT');
  const lastUpsert = upserts.find(a => a.new_values && a.new_values.t2 === 3) || {};
  assert(upserts.length === 2
    && upserts[0].old_values === null && upserts[0].new_values && upserts[0].new_values.t2 === 2
    && lastUpsert.old_values && lastUpsert.old_values.t2 === 2
    && lastUpsert.new_values && lastUpsert.new_values.t2 === 3
    && String(lastUpsert.performed_by) === String(admin._id)
    && typeof lastUpsert.ip_address === 'string' && lastUpsert.ip_address.length > 0,
  'QA4-E3: audit PAYROLL_ENTRY_UPSERT old null->t2=2->3, performed_by=admin, co ip',
  JSON.stringify(lastUpsert).slice(0, 250));

  // E3/E4: DELETE khong reason -> 400 entry nguyen ven; co reason -> 200 + audit
  const delNoReason = await request(app)
    .delete(`/api/payroll-timesheet/entry/${employee._id}/${MON1}`)
    .set('Authorization', `Bearer ${adminToken}`);
  const entryAfterNoReason = await PayrollTimesheetEntry.findOne({ user_id: employee._id, date: MON1 }).lean();
  assert(delNoReason.status === 400 && entryAfterNoReason && entryAfterNoReason.t2 === 3,
    'QA4-E4: DELETE khong reason -> 400, entry t2=3 nguyen ven trong DB',
    `status=${delNoReason.status} t2=${entryAfterNoReason && entryAfterNoReason.t2}`);

  const delReason = await request(app)
    .delete(`/api/payroll-timesheet/entry/${employee._id}/${MON1}`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ reason: 'Nhap nham gio OT' });
  const delAudits = await auditsOf('PAYROLL_ENTRY_DELETE');
  const entryAfterDelete = await PayrollTimesheetEntry.findOne({ user_id: employee._id, date: MON1 }).lean();
  assert(delReason.status === 200 && !entryAfterDelete && delAudits.length === 1
    && delAudits[0].old_values && delAudits[0].old_values.t2 === 3
    && delAudits[0].new_values && delAudits[0].new_values.reason === 'Nhap nham gio OT',
  'QA4-E5: DELETE co reason -> 200, entry bien mat, audit DELETE kem old/reason',
  `status=${delReason.status} audits=${delAudits.length}`);

  // E5: ep loi ghi audit TRONG transaction -> rollback ca upsert (DB that)
  const origAuditCreate = AuditLog.create;
  AuditLog.create = async () => { throw new Error('QA-4e injected audit fault'); };
  let faultRes;
  try {
    faultRes = await putEntry({ user_id: String(employee._id), date: MON1, t2: 5 });
  } finally {
    AuditLog.create = origAuditCreate;
  }
  const entryAfterFault = await PayrollTimesheetEntry.findOne({ user_id: employee._id, date: MON1 }).lean();
  assert(faultRes.status === 500 && !entryAfterFault,
    'QA4-E6: loi ghi audit trong tx -> 500 va rollback (entry khong ton tai)',
    `status=${faultRes.status} entry=${JSON.stringify(entryAfterFault)}`);

  const putRecovered = await putEntry({ user_id: String(employee._id), date: MON1, t2: 5 });
  const entryRecovered = await PayrollTimesheetEntry.findOne({ user_id: employee._id, date: MON1 }).lean();
  assert(putRecovered.status === 200 && entryRecovered && entryRecovered.t2 === 5,
    'QA4-E7: khoi phuc AuditLog.create -> PUT thanh cong, entry t2=5');

  // E8 (OP-4 ghim spec lead): payroll LUON audit moi PUT ke ca khi gia tri trung
  // gia tri cu (khac settings dedup E9 — khac biet la chu y, khong phai bug).
  const upsertsBeforeSame = (await auditsOf('PAYROLL_ENTRY_UPSERT')).length;
  const putSame = await putEntry({ user_id: String(employee._id), date: MON1, t2: 5 });
  const upsertsAfterSame = await auditsOf('PAYROLL_ENTRY_UPSERT');
  const sameAudit = upsertsAfterSame[upsertsAfterSame.length - 1] || {};
  assert(putSame.status === 200 && upsertsAfterSame.length === upsertsBeforeSame + 1
    && sameAudit.old_values && sameAudit.old_values.t2 === 5
    && sameAudit.new_values && sameAudit.new_values.t2 === 5,
  'QA4-E12: PUT payroll trung gia tri cu (t2=5) van sinh audit old=5/new=5 (spec luon-audit)',
  `status=${putSame.status} audits ${upsertsBeforeSame} -> ${upsertsAfterSame.length}`);

  // E6/E7 (OP-5): settings chi audit field thuc su doi; field cam bi allowlist bo qua; lap lai khong sinh audit
  const settingsBefore = (await auditsOf('SYSTEM_SETTING_UPDATED')).length;
  const putSettings = await request(app)
    .put('/api/settings')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ lunch_break_start: '12:00', role: 'admin' });
  const settingAudits = await auditsOf('SYSTEM_SETTING_UPDATED');
  const lastSettingAudit = settingAudits[settingAudits.length - 1] || {};
  const settingDoc = await SystemSetting.findOne({ key: 'global' }).lean();
  assert(putSettings.status === 200
    && settingAudits.length === settingsBefore + 1
    && Object.keys(lastSettingAudit.new_values || {}).join(',') === 'lunch_break_start'
    && lastSettingAudit.old_values.lunch_break_start === '12:30'
    && lastSettingAudit.new_values.lunch_break_start === '12:00'
    && settingDoc.lunch_break_start === '12:00',
  'QA4-E8: settings doi lunch_break_start -> audit chi field doi (old 12:30/new 12:00), field cam role bi bo qua',
  JSON.stringify(lastSettingAudit).slice(0, 250));

  const putSettingsAgain = await request(app)
    .put('/api/settings')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ lunch_break_start: '12:00' });
  const settingAuditsAfter = await auditsOf('SYSTEM_SETTING_UPDATED');
  assert(putSettingsAgain.status === 200 && settingAuditsAfter.length === settingAudits.length,
    'QA4-E9: PUT settings khong doi gi -> khong sinh audit moi',
    `audits ${settingAudits.length} -> ${settingAuditsAfter.length}`);

  // E8: overrideAttendance — loi ghi AttendanceAuditLog trong tx rollback ca lan sua gio
  const att = await Attendance.create({
    user_id: employee._id, date: MON2,
    check_in_time: new Date(`${MON2}T09:00:00+07:00`),
    check_out_time: new Date(`${MON2}T18:30:00+07:00`),
    check_in_type: 'office', status: 'present',
  });
  const origAttAuditCreate = AttendanceAuditLog.create;
  AttendanceAuditLog.create = async () => { throw new Error('QA-4e injected attendance-audit fault'); };
  let overrideFaultRes;
  try {
    overrideFaultRes = await request(app)
      .put(`/api/attendance/override/${att._id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ check_in_time: '10:00', check_out_time: '19:00', notes: 'QA4e sua gio' });
  } finally {
    AttendanceAuditLog.create = origAttAuditCreate;
  }
  const attAfterFault = await Attendance.findById(att._id).lean();
  const origIn = new Date(`${MON2}T09:00:00+07:00`).getTime();
  assert(overrideFaultRes.status === 500
    && attAfterFault && new Date(attAfterFault.check_in_time).getTime() === origIn,
  'QA4-E10: loi AttendanceAuditLog trong tx -> override 500, gio trong DB nguyen ven (09:00)',
  `status=${overrideFaultRes.status} in=${attAfterFault && attAfterFault.check_in_time}`);

  const overrideOk = await request(app)
    .put(`/api/attendance/override/${att._id}`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ check_in_time: '10:00', check_out_time: '19:00', notes: 'QA4e sua gio' });
  const attAudits = await AttendanceAuditLog.find({ attendance_id: att._id }).lean();
  const attAfterOk = await Attendance.findById(att._id).lean();
  assert(overrideOk.status === 200 && attAudits.length === 1
    && new Date(attAfterOk.check_in_time).getTime() === new Date(`${MON2}T10:00:00+07:00`).getTime(),
  'QA4-E11: khoi phuc audit -> override 200, gio doi thanh 10:00 va co AttendanceAuditLog',
  `status=${overrideOk.status} audits=${attAudits.length}`);
}

async function scenarioFreezeAdversarial() {
  console.log('\n[QA-4f] OP-3 đóng băng T1/T5 khi chốt tháng vs Settings đổi sau chốt (đối nghịch)');
  await harness.clearDb();
  await AuditLog.deleteMany({});
  const { admin, employee, adminToken } = await harness.seedBase();

  const mkAtt = (date) => Attendance.create({
    user_id: employee._id, date,
    check_in_time: new Date(`${date}T09:00:00+07:00`),
    check_out_time: new Date(`${date}T18:30:00+07:00`),
    check_in_type: 'office', status: 'present',
  });
  await mkAtt(MON1);
  await mkAtt(TUE1);

  const putEntry = (body) => request(app)
    .put('/api/payroll-timesheet/entry')
    .set('Authorization', `Bearer ${adminToken}`)
    .send(body);
  const toggle = (is_locked) => request(app)
    .post('/api/timesheet-lock/toggle')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ month: 12, year: 2026, is_locked });
  const putSettings = (body) => request(app)
    .put('/api/settings')
    .set('Authorization', `Bearer ${adminToken}`)
    .send(body);
  const getCells = async () => {
    const res = await request(app)
      .get('/api/payroll-timesheet?month=12&year=2026')
      .set('Authorization', `Bearer ${adminToken}`);
    const map = {};
    (res.body.days || [])
      .filter(d => String(d.user_id) === String(employee._id))
      .forEach(d => {
        map[d.date] = { t1: d.effective.t1, t2: d.effective.t2, t3: d.effective.t3, t4: d.effective.t4, t5: d.effective.t5 };
      });
    return { status: res.status, map };
  };

  await putEntry({ user_id: String(employee._id), date: MON1, t2: 2 });

  const lock1 = await toggle(true);
  assert(lock1.status === 200, 'QA4-F1a: toggle lock thang 12/2026 tra 200', `status=${lock1.status} body=${JSON.stringify(lock1.body).slice(0, 200)}`);

  const monEntry = await PayrollTimesheetEntry.findOne({ user_id: employee._id, date: MON1 }).lean();
  const tueEntry = await PayrollTimesheetEntry.findOne({ user_id: employee._id, date: TUE1 }).lean();
  assert(monEntry && monEntry.frozen_t1 === 8 && monEntry.frozen_t5 === 0
    && tueEntry && tueEntry.frozen_t1 === 8 && tueEntry.frozen_t5 === 0,
  'QA4-F1: chot thang ghi frozen_t1=8/frozen_t5=0 cho ngay co entry hoac gio vao/ra',
  `MON1 frozen=${monEntry && monEntry.frozen_t1}/${monEntry && monEntry.frozen_t5} TUE1 frozen=${tueEntry && tueEntry.frozen_t1}/${tueEntry && tueEntry.frozen_t5}`);

  const cellsLocked = await getCells();
  const settingsRes = await putSettings({
    lunch_break_start: '11:30', lunch_break_end: '13:00',
    work_start_time: '08:00', work_end_time: '17:30',
  });
  const cellsAfterSettings = await getCells();
  assert(settingsRes.status === 200
    && JSON.stringify(cellsAfterSettings.map[MON1]) === JSON.stringify(cellsLocked.map[MON1])
    && JSON.stringify(cellsAfterSettings.map[TUE1]) === JSON.stringify(cellsLocked.map[TUE1]),
  'QA4-F2: thang da khoa -> doi lunch/work_start/work_end thi moi o T1-T5 giu nguyen (diff rong)',
  `truoc=${JSON.stringify(cellsLocked.map)} sau=${JSON.stringify(cellsAfterSettings.map)}`);

  const unlock1 = await toggle(false);
  const auditsBeforeEdit = await AuditLog.countDocuments({ action: 'PAYROLL_ENTRY_UPSERT' });
  const editRes = await putEntry({ user_id: String(employee._id), date: MON1, t1: 6 });
  const auditsAfterEdit = await AuditLog.countDocuments({ action: 'PAYROLL_ENTRY_UPSERT' });
  assert(unlock1.status === 200 && editRes.status === 200 && auditsAfterEdit === auditsBeforeEdit + 1,
  'QA4-F3: mo khoa sua 1 entry (t1=6) co audit',
  `unlock=${unlock1.status} edit=${editRes.status} audits ${auditsBeforeEdit} -> ${auditsAfterEdit}`);

  const lock2 = await toggle(true);
  await putSettings({ work_end_time: '16:30' });
  const cellsRelocked = await getCells();
  assert(lock2.status === 200 && cellsRelocked.map[MON1] && cellsRelocked.map[MON1].t1 === 6,
  'QA4-F4: khoa lai + doi settings -> gia tri da sua (t1=6) giu nguyen',
  `MON1=${JSON.stringify(cellsRelocked.map[MON1])}`);

  await toggle(false);
  const cellsUnlocked = await getCells();
  // TUE1 (chi att, khong entry sua tay): windows song 08:00-16:30/11:30-13:00,
  // att 09:00-18:30 -> 150+210=360p -> t1=6 (lech khoi frozen 8 luc khoa).
  assert(cellsUnlocked.map[TUE1] && cellsUnlocked.map[TUE1].t1 === 6
    && cellsUnlocked.map[TUE1].t1 !== 8,
  'QA4-F5: thang chua chot van troi theo settings moi (TUE1 t1=6, khac frozen 8)',
  `TUE1=${JSON.stringify(cellsUnlocked.map[TUE1])}`);
}

async function main() {
  const started = Date.now();
  try {
    await harness.start();
  } catch (err) {
    console.error(`\n✗ [FAIL] harness.start: ${err.message}`);
    process.exit(2);
  }
  try {
    await scenarioApproveHappyPath();
    await scenarioApproveRollback();
    await scenarioPayrollUniqueAndLock();
    await scenarioAutoHeal();
    await scenarioAuditAtomic();
    await scenarioFreezeAdversarial();
  } catch (err) {
    failed++;
    console.error('✗ [FAIL] kịch bản throw:', err);
  } finally {
    await harness.stop();
  }
  console.log(`\nQA-4 moneyFlows: ${passed} PASS / ${failed} FAIL (${Date.now() - started}ms)`);
  process.exit(failed === 0 ? 0 : 1);
}

if (require.main === module) {
  main();
}

module.exports = { main };
