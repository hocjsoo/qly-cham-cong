// tests/db/concurrency.test.js — QA-5 (task-9): CONCURRENCY THẬT trên MongoMemoryReplSet.
//
// CHẠY RIÊNG (ngoài runner mặc định): npm run test:db (moneyFlows rồi concurrency).
// Mỗi kịch bản lặp ROUNDS lần với seed sạch (clearDb + seedBase) để chống flake:
//
//  1. Approve cùng 1 đơn song song 2 lần -> đúng 1 lần 200, trừ phép đúng 1 lần.
//  2. Check-in trùng song song 2 lần -> đúng 1 bản ghi Attendance hôm nay.
//  3. Toggle khóa tháng đua PUT payroll entry -> không 500; trạng thái cuối trong DB
//     nhất quán (khóa tồn tại; entry hoặc được ghi trước khóa hoặc bị 403 sạch).
//  4. confirm-suggestions song song 2 lần -> đúng 1 entry cho ngày có gợi ý T2.
//
// Đây là đường tiền: nếu một invariant vỡ -> FAIL và giữ nguyên assert (báo lead mở
// ticket BE), KHÔNG nới assert cho qua và KHÔNG sửa logic prod trong suite này.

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

const ROUNDS = 3;
let passed = 0;
let failed = 0;
function assert(cond, name, details = '') {
  if (cond) { passed++; console.log(`  ✓ [PASS] ${name} ${details}`); }
  else { failed++; console.error(`  ✗ [FAIL] ${name} ${details}`); }
}

const MON = '2026-12-07';
const TUE = '2026-12-08';
const ENTRY_DATE = '2026-12-03';

async function freshSeed() {
  await harness.clearDb();
  return harness.seedBase();
}

// --- Kịch bản 1: 2 leader/admin duyệt cùng 1 đơn nghỉ phép năm (2 ngày) song song ---
async function scenarioParallelApprove(round) {
  const { admin, employee, adminToken } = await freshSeed();
  const reqDoc = await Request.create({
    user_id: employee._id, type: 'annual_leave',
    start_date: MON, end_date: TUE, reason: 'QA-5 concurrency', status: 'pending',
  });

  const [r1, r2] = await Promise.all([
    request(app).put(`/api/requests/${reqDoc._id}/approve`).set('Authorization', `Bearer ${adminToken}`).send({}),
    request(app).put(`/api/requests/${reqDoc._id}/approve`).set('Authorization', `Bearer ${adminToken}`).send({}),
  ]);
  const okCount = [r1, r2].filter((r) => r.status === 200).length;
  assert(okCount === 1, `QA5-1.r${round}: đúng 1 approve thắng (200)`, `statuses=${r1.status},${r2.status}`);

  const bal = await LeaveBalance.findOne({ user_id: employee._id, year: 2026 }).lean();
  assert(bal && bal.annual_leave_used === 5, `QA5-1.r${round}: trừ phép đúng 1 lần (used 3->5, không phải 7)`, `used=${bal && bal.annual_leave_used}`);

  const after = await Request.findById(reqDoc._id).lean();
  assert(after && after.status === 'approved', `QA5-1.r${round}: đơn approved đúng một lần trong DB`);
}

// --- Kịch bản 2: spam check-in 2 request song song cùng user ---
async function scenarioParallelCheckin(round) {
  const { employee, employeeToken } = await freshSeed();
  const todayVn = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });
  const payload = { lat: 10.7769, lng: 106.7009, type: 'office' };

  const [r1, r2] = await Promise.all([
    request(app).post('/api/attendance/checkin').set('Authorization', `Bearer ${employeeToken}`).send(payload),
    request(app).post('/api/attendance/checkin').set('Authorization', `Bearer ${employeeToken}`).send(payload),
  ]);
  assert(r1.status < 500 && r2.status < 500, `QA5-2.r${round}: cả 2 check-in không 500`, `statuses=${r1.status},${r2.status}`);

  const docs = await Attendance.find({ user_id: employee._id, date: todayVn }).lean();
  assert(docs.length === 1, `QA5-2.r${round}: đúng 1 Attendance hôm nay (unique {{user_id,date}} + fallback update)`, `count=${docs.length}`);
}

// --- Kịch bản 3: toggle khóa tháng đua PUT payroll entry ---
async function scenarioLockVsEntry(round) {
  const { employee, adminToken } = await freshSeed();

  const [toggleRes, entryRes] = await Promise.all([
    request(app).post('/api/timesheet-lock/toggle')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ month: 12, year: 2026, is_locked: true }),
    request(app).put('/api/payroll-timesheet/entry')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ user_id: String(employee._id), date: ENTRY_DATE, t1: 8, t2: 0, t3: 0, t4: 0, t5: 0 }),
  ]);
  assert(toggleRes.status < 500 && entryRes.status < 500,
    `QA5-3.r${round}: đua khóa/ghi không bên nào 500`, `toggle=${toggleRes.status} entry=${entryRes.status}`);
  assert(toggleRes.status === 200, `QA5-3.r${round}: toggle khóa thắng/thành công`, `toggle=${toggleRes.status}`);
  assert(entryRes.status === 200 || entryRes.status === 403,
    `QA5-3.r${round}: entry hoặc ghi trước khóa (200) hoặc bị chặn sạch (403)`, `entry=${entryRes.status}`);

  const locks = await TimesheetLock.find({ month: 12, year: 2026, user_id: null }).lean();
  assert(locks.length === 1 && locks[0].is_locked === true,
    `QA5-3.r${round}: DB nhất quán — đúng 1 lock record, is_locked=true`, `count=${locks.length}`);

  const entry = await PayrollTimesheetEntry.findOne({ user_id: employee._id, date: ENTRY_DATE }).lean();
  if (entryRes.status === 200) {
    assert(entry && entry.t1 === 8, `QA5-3.r${round}: entry thắng đua -> tồn tại trong DB với t1=8`, `entry=${entry && entry.t1}`);
  } else {
    assert(!entry, `QA5-3.r${round}: khóa thắng đua -> không entry nào lọt qua`, `entry=${entry ? 'exists' : 'null'}`);
  }

  // Sau khi ổn định, khóa phải chặn hiệu lực: ghi tiếp bị 403.
  const after = await request(app).put('/api/payroll-timesheet/entry')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ user_id: String(employee._id), date: ENTRY_DATE, t1: 4, t2: 0, t3: 0, t4: 0, t5: 0 });
  assert(after.status === 403, `QA5-3.r${round}: sau đua, ghi tiếp vào tháng đã khóa bị 403`, `status=${after.status}`);
}

// --- Kịch bản 4: confirm-suggestions 2 lần song song -> không trùng entry ---
async function scenarioParallelConfirm(round) {
  const { employee, adminToken } = await freshSeed();
  // Ngày có gợi ý T2: vào 09:00 ra 21:00 -> T1=8, T2 gợi ý 2 (khung 19:00-21:00).
  await Attendance.create({
    user_id: employee._id, date: ENTRY_DATE,
    check_in_time: new Date(`${ENTRY_DATE}T09:00:00+07:00`),
    check_out_time: new Date(`${ENTRY_DATE}T21:00:00+07:00`),
    check_in_type: 'office', status: 'present',
  });

  const [r1, r2] = await Promise.all([
    request(app).post('/api/payroll-timesheet/confirm-suggestions')
      .set('Authorization', `Bearer ${adminToken}`).send({ month: 12, year: 2026, user_id: String(employee._id) }),
    request(app).post('/api/payroll-timesheet/confirm-suggestions')
      .set('Authorization', `Bearer ${adminToken}`).send({ month: 12, year: 2026, user_id: String(employee._id) }),
  ]);
  assert(r1.status === 200 && r2.status === 200, `QA5-4.r${round}: cả 2 confirm đều 200`, `statuses=${r1.status},${r2.status}`);

  const entries = await PayrollTimesheetEntry.find({ user_id: employee._id, date: ENTRY_DATE }).lean();
  assert(entries.length === 1, `QA5-4.r${round}: đúng 1 entry cho ngày được confirm song song`, `count=${entries.length}`);
  assert(entries.length === 1 && entries[0].t2 === 2, `QA5-4.r${round}: entry mang gợi ý T2=2`, `t2=${entries[0] && entries[0].t2}`);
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
      console.log(`\n===== QA-5 concurrency — round ${round}/${ROUNDS} =====`);
      await scenarioParallelApprove(round);
      await scenarioParallelCheckin(round);
      await scenarioLockVsEntry(round);
      await scenarioParallelConfirm(round);
    }
  } catch (err) {
    failed++;
    console.error('✗ [FAIL] kịch bản throw:', err);
  } finally {
    await harness.stop();
  }
  console.log(`\nQA-5 concurrency: ${passed} PASS / ${failed} FAIL (${Date.now() - started}ms, ${ROUNDS} rounds)`);
  process.exit(failed === 0 ? 0 : 1);
}

if (require.main === module) {
  main();
}

module.exports = { main };
