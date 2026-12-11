// tests/db/freezeOp3.test.js — QA task-10: 3 khoảng trắng OP-3 (đóng băng T1/T5 khi chốt tháng).
//
// CHẠY RIÊNG (ngoài runner mặc định): npm run test:db (moneyFlows -> concurrency -> freezeOp3).
// Mỗi kịch bản lặp ROUNDS lần với seed sạch (clearDb + seedBase) để chống flake:
//
//  1. Khóa RIÊNG từng nhân viên: chỉ người đó frozen T1; người khác trôi theo Settings mới.
//     (freezeMonth lọc theo userId + mergeEffective useFrozen theo từng user)
//  2. Ngày lễ đi làm (T5 có giờ vào/ra) qua freezeMonth: đổi Settings không đổi effective T5;
//     Chủ Nhật có gợi ý: entry đóng băng không gắn T3 — gợi ý sống tính lại theo Settings mới.
//  3. /export payroll tháng đã khóa: đổi Settings -> T1/T5 trong FILE xuất vẫn = frozen.
//
// Số học gợi ý (Settings seed: 09:00-18:30, nghỉ trưa 12:30-14:00; đổi lunch_break_start -> 12:00):
//  - Ngày thường 09:00->21:00: T1 cũ = 210+270 = 480' = 8h; T1 mới = 180+270 = 450' = 7.5h.
//  - Lễ đi làm 09:00->17:00: T5 cũ = 480-90 = 390' = 6.5h; T5 mới (nếu không khóa) = 480-120 = 6h.
//  - CN 09:00->13:00: T3 cũ = 240-30 = 210' = 3.5h; T3 mới = 240-60 = 180' = 3h.
//
// Đường tiền + đóng băng: invariant vỡ -> FAIL và giữ nguyên assert (báo lead mở ticket BE),
// KHÔNG nới assert cho qua và KHÔNG sửa logic prod trong suite này.

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'et_office_jwt_secret_key_2026_super_secure_test_123456';

const request = require('supertest');
const ExcelJS = require('exceljs');
const harness = require('./harness');

const app = require('../../src/app');
const User = require('../../src/models/User');
const Attendance = require('../../src/models/Attendance');
const Holiday = require('../../src/models/Holiday');
const PayrollTimesheetEntry = require('../../src/models/PayrollTimesheetEntry');

const ROUNDS = 2;
let passed = 0;
let failed = 0;
function assert(cond, name, details = '') {
  if (cond) { passed++; console.log(`  ✓ [PASS] ${name} ${details}`); }
  else { failed++; console.error(`  ✗ [FAIL] ${name} ${details}`); }
}

const MON = '2026-12-07';
const SUN = '2026-12-06';
const HOLIDAY = '2026-12-25';
const MONTH_Q = 'month=12&year=2026';

async function freshSeed() {
  await harness.clearDb();
  return harness.seedBase();
}

async function seedWorkday(userId, date, outTime) {
  await Attendance.create({
    user_id: userId, date,
    check_in_time: new Date(`${date}T09:00:00+07:00`),
    check_out_time: new Date(`${date}T${outTime}:00+07:00`),
    check_in_type: 'office', status: 'present',
  });
}

async function getDay(adminToken, userId, date) {
  const res = await request(app).get(`/api/payroll-timesheet?${MONTH_Q}`)
    .set('Authorization', `Bearer ${adminToken}`);
  if (res.status !== 200) return { status: res.status, day: null };
  const day = (res.body.days || []).find(
    (d) => String(d.user_id) === String(userId) && d.date === date,
  );
  return { status: 200, day: day || null };
}

async function shiftLunchStart(adminToken) {
  const res = await request(app).put('/api/settings')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ lunch_break_start: '12:00' });
  return res.status;
}

// --- Kịch bản 1: khóa riêng 1 nhân viên -> người đó frozen, người khác trôi theo Settings ---
async function scenarioPerEmployeeFreeze(round) {
  const { employee, adminToken } = await freshSeed();
  const colleague = await User.create({
    employee_code: 'QA-EMP2', email: 'qa-emp2@et-test.local',
    password_hash: 'qa-seed-not-for-login', full_name: 'QA Colleague', role: 'employee', is_active: true,
  });
  await seedWorkday(employee._id, MON, '21:00');
  await seedWorkday(colleague._id, MON, '21:00');

  const pre = await getDay(adminToken, employee._id, MON);
  assert(pre.day && pre.day.effective.t1 === 8,
    `QA10-1.r${round}: pre-lock cả hai cùng T1=8 (mốc neo trước đóng băng)`, `t1=${pre.day && pre.day.effective.t1}`);

  const toggle = await request(app).post('/api/timesheet-lock/toggle')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ month: 12, year: 2026, user_id: String(employee._id), is_locked: true });
  assert(toggle.status === 200, `QA10-1.r${round}: toggle khóa riêng nhân viên 200`, `status=${toggle.status}`);

  const putStatus = await shiftLunchStart(adminToken);
  assert(putStatus === 200, `QA10-1.r${round}: PUT settings đổi lunch_break_start 200`, `status=${putStatus}`);

  const frozenDay = await getDay(adminToken, employee._id, MON);
  assert(frozenDay.day && frozenDay.day.effective.t1 === 8,
    `QA10-1.r${round}: nhân viên ĐÃ KHÓA giữ T1=8 sau đổi Settings`, `t1=${frozenDay.day && frozenDay.day.effective.t1}`);
  assert(frozenDay.day && frozenDay.day.suggested.t1 === 8,
    `QA10-1.r${round}: gợi ý của người đã khóa cũng ổn định =8 (payload đóng băng hoàn toàn)`, `t1=${frozenDay.day && frozenDay.day.suggested.t1}`);

  const otherDay = await getDay(adminToken, colleague._id, MON);
  assert(otherDay.day && otherDay.day.effective.t1 === 7.5,
    `QA10-1.r${round}: nhân viên CHƯA KHÓA trôi theo Settings mới T1=7.5`, `t1=${otherDay.day && otherDay.day.effective.t1}`);
  assert(otherDay.day && otherDay.day.suggested.t1 === 7.5,
    `QA10-1.r${round}: gợi ý của người chưa khóa =7.5 theo Settings mới`, `t1=${otherDay.day && otherDay.day.suggested.t1}`);

  const frozenEntry = await PayrollTimesheetEntry.findOne({ user_id: employee._id, date: MON }).lean();
  assert(frozenEntry && frozenEntry.frozen_t1 === 8,
    `QA10-1.r${round}: DB có frozen_t1=8 cho người đã khóa`, `frozen_t1=${frozenEntry && frozenEntry.frozen_t1}`);
  const otherEntry = await PayrollTimesheetEntry.findOne({ user_id: colleague._id, date: MON }).lean();
  assert(!otherEntry,
    `QA10-1.r${round}: DB KHÔNG có entry đóng băng cho người chưa khóa (lọc theo userId)`, `entry=${otherEntry ? 'exists' : 'null'}`);
}

// --- Kịch bản 2: lễ đi làm T5 qua freezeMonth + Chủ Nhật giữ gợi ý sống ---
async function scenarioHolidayAndSunday(round) {
  const { employee, adminToken } = await freshSeed();
  await Holiday.create({ name: 'QA Holiday', date: HOLIDAY, is_paid: true });
  await seedWorkday(employee._id, HOLIDAY, '17:00');
  await seedWorkday(employee._id, SUN, '13:00');

  const preHol = await getDay(adminToken, employee._id, HOLIDAY);
  assert(preHol.day && preHol.day.effective.t5 === 6.5,
    `QA10-2.r${round}: pre-lock lễ đi làm T5=6.5`, `t5=${preHol.day && preHol.day.effective.t5}`);
  const preSun = await getDay(adminToken, employee._id, SUN);
  assert(preSun.day && preSun.day.suggested.t3 === 3.5,
    `QA10-2.r${round}: pre-lock Chủ Nhật gợi ý T3=3.5`, `t3=${preSun.day && preSun.day.suggested.t3}`);
  assert(preSun.day && preSun.day.effective.t3 === 0,
    `QA10-2.r${round}: pre-lock Chủ Nhật effective T3=0 (T2-T4 chỉ tính sau khi Admin xác nhận — mergeEffective)`, `t3=${preSun.day && preSun.day.effective.t3}`);

  const toggle = await request(app).post('/api/timesheet-lock/toggle')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ month: 12, year: 2026, is_locked: true });
  assert(toggle.status === 200, `QA10-2.r${round}: toggle khóa toàn tháng 200`, `status=${toggle.status}`);

  const putStatus = await shiftLunchStart(adminToken);
  assert(putStatus === 200, `QA10-2.r${round}: PUT settings đổi lunch_break_start 200`, `status=${putStatus}`);

  const postHol = await getDay(adminToken, employee._id, HOLIDAY);
  assert(postHol.day && postHol.day.effective.t5 === 6.5,
    `QA10-2.r${round}: lễ đi làm T5 GIỮ 6.5 sau đổi Settings (không khóa sẽ thành 6)`, `t5=${postHol.day && postHol.day.effective.t5}`);
  assert(postHol.day && postHol.day.suggested.t5 === 6.5,
    `QA10-2.r${round}: gợi ý T5 của ngày lễ đã khóa cũng đóng băng =6.5`, `t5=${postHol.day && postHol.day.suggested.t5}`);

  const postSun = await getDay(adminToken, employee._id, SUN);
  assert(postSun.day && postSun.day.suggested.t3 === 3,
    `QA10-2.r${round}: Chủ Nhật gợi ý T3 giữ nguyên cơ chế sống — tính lại theo Settings mới =3 (không bị đóng băng 3.5)`, `t3=${postSun.day && postSun.day.suggested.t3}`);
  assert(postSun.day && postSun.day.effective.t3 === 0,
    `QA10-2.r${round}: Chủ Nhật effective T3 vẫn =0 sau freeze (entry đóng băng không vật chất hóa gợi ý T3)`, `t3=${postSun.day && postSun.day.effective.t3}`);
  assert(postSun.day && postSun.day.effective.t5 === 0,
    `QA10-2.r${round}: Chủ Nhật effective T5=0 với entry đóng băng tồn tại`, `t5=${postSun.day && postSun.day.effective.t5}`);

  const holEntry = await PayrollTimesheetEntry.findOne({ user_id: employee._id, date: HOLIDAY }).lean();
  assert(holEntry && holEntry.frozen_t5 === 6.5,
    `QA10-2.r${round}: DB frozen_t5=6.5 cho ngày lễ đi làm`, `frozen_t5=${holEntry && holEntry.frozen_t5}`);
}

// --- Kịch bản 3: /export tháng đã khóa — T1/T5 trong file = frozen sau khi đổi Settings ---
async function scenarioExportFrozen(round) {
  const { employee, adminToken } = await freshSeed();
  await Holiday.create({ name: 'QA Holiday', date: HOLIDAY, is_paid: true });
  await seedWorkday(employee._id, MON, '21:00');
  await seedWorkday(employee._id, HOLIDAY, '17:00');

  const toggle = await request(app).post('/api/timesheet-lock/toggle')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ month: 12, year: 2026, is_locked: true });
  assert(toggle.status === 200, `QA10-3.r${round}: toggle khóa toàn tháng 200`, `status=${toggle.status}`);

  const putStatus = await shiftLunchStart(adminToken);
  assert(putStatus === 200, `QA10-3.r${round}: PUT settings đổi lunch_break_start 200 (không khóa: T1->7.5, T5->6)`, `status=${putStatus}`);

  const res = await new Promise((resolve, reject) => {
    request(app).get(`/api/payroll-timesheet/export?${MONTH_Q}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .parse((resp, cb) => {
        const chunks = [];
        resp.on('data', (c) => chunks.push(c));
        resp.on('end', () => cb(null, Buffer.concat(chunks)));
        resp.on('error', cb);
      })
      .end((err, r) => (err ? reject(err) : resolve(r)));
  });
  assert(res.status === 200, `QA10-3.r${round}: GET /export tháng đã khóa 200`, `status=${res.status}`);
  if (res.status !== 200) return;

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(res.body);
  const sheet = workbook.getWorksheet('Chốt công T1-T5');
  assert(Boolean(sheet), `QA10-3.r${round}: file xuất có sheet 'Chốt công T1-T5'`);
  if (!sheet) return;

  const headerRow = sheet.getRow(1);
  const colOf = (header) => {
    let found = 0;
    headerRow.eachCell((cell, colNumber) => { if (cell.value === header) found = colNumber; });
    return found;
  };
  const nameCol = colOf('Họ và tên');
  const t1Col = colOf('T1 (giờ)');
  const t5Col = colOf('T5 (giờ)');
  let empRow = null;
  sheet.eachRow((row) => {
    if (nameCol && row.getCell(nameCol).value === 'QA Employee') empRow = row;
  });
  assert(Boolean(empRow), `QA10-3.r${round}: file xuất có dòng nhân viên QA Employee`);

  const t1 = empRow ? Number(empRow.getCell(t1Col).value) : NaN;
  const t5 = empRow ? Number(empRow.getCell(t5Col).value) : NaN;
  assert(t1 === 8, `QA10-3.r${round}: T1 trong FILE xuất = 8 (frozen, không trôi 7.5)`, `t1=${t1}`);
  assert(t5 === 6.5, `QA10-3.r${round}: T5 trong FILE xuất = 6.5 (frozen, không trôi 6)`, `t5=${t5}`);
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
    for (let round = 1; round <= ROUNDS; round++) {
      console.log(`\n===== QA10 freeze OP-3 — round ${round}/${ROUNDS} =====`);
      await scenarioPerEmployeeFreeze(round);
      await scenarioHolidayAndSunday(round);
      await scenarioExportFrozen(round);
    }
  } catch (err) {
    failed++;
    console.error('✗ [FAIL] kịch bản throw:', err);
  } finally {
    await harness.stop();
  }
  console.log(`\nQA10 freeze OP-3: ${passed} PASS / ${failed} FAIL (${Date.now() - started}ms, ${ROUNDS} rounds)`);
  process.exit(failed === 0 ? 0 : 1);
}

if (require.main === module) {
  main();
}

module.exports = { main };
