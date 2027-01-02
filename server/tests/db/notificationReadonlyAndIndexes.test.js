// tests/db/notificationReadonlyAndIndexes.test.js
// P0.1: GET /api/notifications read-only (0 write) + luồng thông báo vẫn hoạt động.
// P0.2: explain("executionStats") trước/sau + parity ranh giới tháng/năm/tháng 2 khi đổi $regex -> $gte/$lt.

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'et_office_jwt_secret_key_2026_super_secure_test_123456';

const mongoose = require('mongoose');
const request = require('supertest');
const harness = require('./harness');
const app = require('../../src/app');

const Attendance = require('../../src/models/Attendance');
const AttendanceAuditLog = require('../../src/models/AttendanceAuditLog');
const User = require('../../src/models/User');
const Expense = require('../../src/models/Expense');
const Request = require('../../src/models/Request');
const TimesheetLock = require('../../src/models/TimesheetLock');
const Holiday = require('../../src/models/Holiday');
const Notification = require('../../src/models/Notification');
const { monthRange, yearRange, EMPTY_RANGE } = require('../../src/utils/dateRange');
const { backfillRequestNotifications } = require('../../src/services/notificationBackfill');

let passed = 0;
let failed = 0;
function assert(cond, name, details = '') {
  if (cond) { passed++; console.log(`  ✓ [PASS] ${name} ${details}`); }
  else { failed++; console.error(`  ✗ [FAIL] ${name} ${details}`); }
}

const WRITE_COMMANDS = /^(insert|update|delete|findAndModify)$/i;
function startWriteMonitor() {
  const writes = [];
  const onStart = (event) => {
    if (WRITE_COMMANDS.test(event.commandName)) {
      writes.push({ command: event.commandName, ns: event.databaseName });
    }
  };
  mongoose.connection.on('commandStarted', onStart);
  return {
    writes,
    stop: () => mongoose.connection.off('commandStarted', onStart),
  };
}

async function scenarioNotificationReadonly() {
  console.log('\n[P0.1] GET /api/notifications read-only & parity luồng thông báo');
  await harness.clearDb();
  const { admin, employee, adminToken, employeeToken } = await harness.seedBase();

  await Notification.create([
    { user_id: employee._id, title: 'TB cá nhân', message: 'Nội dung 1', type: 'system', link: '/history' },
    { user_id: null, title: '📢 THÔNG BÁO NGHỈ LỄ: TẾT', message: 'Lịch cũ', type: 'announcement' },
  ]);
  await Holiday.create({ name: 'Tết Nguyên Đán', date: '2027-02-06', end_date: '2027-02-12', note: 'Nghỉ lễ đầy đủ theo thông báo công ty' });

  // Có sẵn đơn pending để chứng minh GET không còn upsert thông báo từ Request.
  await Request.create({ user_id: employee._id, type: 'other', start_date: '2026-12-08', reason: 'Đơn kiểm thử' });

  const monitor = startWriteMonitor();
  let firstBody = null;
  for (let i = 0; i < 5; i++) {
    const res = await request(app).get('/api/notifications').set('Authorization', `Bearer ${employeeToken}`);
    assert(res.status === 200, `GET /api/notifications lần ${i + 1} trả 200`, `status=${res.status}`);
    if (i === 0) firstBody = res.body;
    else assert(
      JSON.stringify(res.body) === JSON.stringify(firstBody),
      `GET lần ${i + 1} trả cùng response (không trùng/đổi thông báo)`
    );
  }
  await request(app).get('/api/notifications').set('Authorization', `Bearer ${adminToken}`);
  monitor.stop();

  assert(monitor.writes.length === 0, 'GET /api/notifications thực hiện 0 thao tác ghi DB', `writes=${monitor.writes.length}`);
  assert(firstBody.notifications.length === 3 && firstBody.unread_count === 3,
    'Response giữ cấu trúc & số thông báo (1 cá nhân + 1 broadcast + 1 đơn legacy chiếu in-memory)',
    `n=${firstBody.notifications.length} unread=${firstBody.unread_count}`);
  assert(firstBody.notifications.every(n => !Object.hasOwn(n, 'notification_key')),
    'Không lộ notification_key nội bộ trong response');
  assert(firstBody.notifications.every(n => !Object.hasOwn(n, 'read_by') && Object.hasOwn(n, 'is_read')),
    'Response ẩn read_by, vẫn trả is_read theo từng user');
  assert(firstBody.notifications.some(n => n.message === 'Nghỉ lễ đầy đủ theo thông báo công ty'),
    'Enrich message ngày lễ vẫn hoạt động (in-memory, không ghi DB)');
  const countBefore = await Notification.countDocuments({});

  // Luồng gửi -> duyệt
  const created = await request(app).post('/api/requests')
    .set('Authorization', `Bearer ${employeeToken}`)
    .send({ type: 'other', start_date: '2026-12-09', end_date: '2026-12-09', reason: 'Xin đổi lịch' });
  assert(created.status === 201, 'POST /api/requests gửi đơn thành công', `status=${created.status}`);
  const notifAfterCreate = await Notification.find({ title: 'Đã gửi đơn thành công', user_id: employee._id });
  assert(notifAfterCreate.length === 1, 'Gửi đơn tạo đúng 1 thông báo cho người gửi', `n=${notifAfterCreate.length}`);
  const reviewed = await request(app).put(`/api/requests/${created.body.request._id}/approve`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({});
  assert(reviewed.status === 200, 'PUT approve duyệt đơn thành công', `status=${reviewed.status} ${JSON.stringify(reviewed.body)}`);
  assert(await Notification.exists({ user_id: employee._id, title: '✅ Đơn của bạn đã được duyệt!' }),
    'Duyệt đơn tạo thông báo cho nhân viên');

  // Luồng từ chối + hoàn tác
  const created2 = await request(app).post('/api/requests')
    .set('Authorization', `Bearer ${employeeToken}`)
    .send({ type: 'other', start_date: '2026-12-10', end_date: '2026-12-10', reason: 'Đơn thứ 2' });
  const rejected = await request(app).put(`/api/requests/${created2.body.request._id}/reject`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ reviewer_note: 'Cần bổ sung lý do' });
  assert(rejected.status === 200, 'PUT reject từ chối đơn thành công', `status=${rejected.status}`);
  assert(await Notification.exists({ user_id: employee._id, title: '❌ Đơn của bạn bị từ chối' }),
    'Từ chối đơn tạo thông báo cho nhân viên');
  const reverted = await request(app).put(`/api/requests/${created2.body.request._id}/revert`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ reason: 'Xem xét lại' });
  assert(reverted.status === 200, 'PUT revert hoàn tác đơn thành công', `status=${reverted.status}`);
  assert(await Notification.exists({ user_id: employee._id, title: '🔄 Đơn đã được chuyển về Chờ duyệt' }),
    'Hoàn tác đơn tạo thông báo cho nhân viên');

  // Thông báo ngày lễ
  const holRes = await request(app).post('/api/holidays')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Lễ Giáng Sinh', date: '2026-12-25', end_date: '2026-12-25', send_notification: true });
  assert(holRes.status === 201, 'POST /api/holidays tạo lễ & phát thông báo', `status=${holRes.status}`);
  assert(await Notification.exists({ user_id: null, title: '📢 THÔNG BÁO NGHỈ LỄ: LỄ GIÁNG SINH' }),
    'Tạo ngày lễ phát thông báo broadcast');

  const monitor2 = startWriteMonitor();
  for (let i = 0; i < 3; i++) {
    const r = await request(app).get('/api/notifications').set('Authorization', `Bearer ${employeeToken}`);
    assert(r.status === 200, `GET sau nghiệp vụ lần ${i + 1} trả 200`);
    assert(r.body.notifications.length <= 30, 'GET giới hạn tối đa 30 thông báo');
  }
  monitor2.stop();
  assert(monitor2.writes.length === 0, 'GET lặp lại sau nghiệp vụ vẫn 0 ghi DB', `writes=${monitor2.writes.length}`);
  assert((await Notification.countDocuments({})) > countBefore, 'Tổng thông báo tăng đúng từ luồng nghiệp vụ (không từ GET)');
}

async function scenarioDateRangeParity() {
  console.log('\n[P0.2] Parity $regex -> $gte/$lt tại ranh giới tháng/năm/tháng 2');
  await harness.clearDb();
  const u = (await harness.seedBase()).employee._id;
  const boundaryDates = [
    '2024-02-28', '2024-02-29', '2024-03-01',
    '2025-02-28', '2025-03-01',
    '2026-01-31', '2026-02-01', '2026-02-28', '2026-03-01',
    '2026-12-31', '2027-01-01',
  ];
  const uniqueDates = [...new Set(boundaryDates)];
  await Attendance.insertMany(uniqueDates.map(date => ({ user_id: u, date, check_in_type: 'office' })));
  await Expense.insertMany(uniqueDates.map(date => ({ user_id: u, date, description: 'd', amount: 1000 })));
  await Request.insertMany(uniqueDates.map(date => ({ user_id: u, type: 'other', start_date: date, reason: 'r' })));

  const months = ['2024-02', '2026-01', '2026-02', '2026-03', '2026-12'];
  const years = ['2024', '2025', '2026', '2027'];
  const ids = docs => docs.map(d => String(d._id)).sort().join(',');

  for (const m of months) {
    const range = monthRange(m.slice(0, 4), m.slice(5, 7));
    const [aOld, aNew] = await Promise.all([
      Attendance.find({ date: { $regex: `^${m}` } }).lean(),
      Attendance.find({ date: range }).lean(),
    ]);
    const [eOld, eNew] = await Promise.all([
      Expense.find({ date: { $regex: `^${m}` } }).lean(),
      Expense.find({ date: range }).lean(),
    ]);
    const [rOld, rNew] = await Promise.all([
      Request.find({ start_date: { $regex: `^${m}` } }).lean(),
      Request.find({ start_date: range }).lean(),
    ]);
    assert(ids(aOld) === ids(aNew) && ids(eOld) === ids(eNew) && ids(rOld) === ids(rNew),
      `Tháng ${m}: Attendance/Expense/Request khớp baseline`, `n=${aNew.length}/${eNew.length}/${rNew.length}`);
  }
  for (const y of years) {
    const range = yearRange(y);
    const [aOld, aNew] = await Promise.all([
      Attendance.find({ date: { $regex: `^${y}-` } }).lean(),
      Attendance.find({ date: range }).lean(),
    ]);
    const [eOld, eNew] = await Promise.all([
      Expense.find({ date: { $regex: `^${y}-` } }).lean(),
      Expense.find({ date: range }).lean(),
    ]);
    assert(ids(aOld) === ids(aNew) && ids(eOld) === ids(eNew),
      `Năm ${y}: Attendance/Expense khớp baseline`, `n=${aNew.length}/${eNew.length}`);
  }
  // Ranh giới tháng 2 nhuận & không nhuận, và tháng 12 -> năm sau
  assert((await Attendance.find({ date: monthRange(2024, 2) })).length === 2, 'Tháng 2/2024 nhuận gồm 28 & 29');
  assert((await Attendance.find({ date: monthRange(2025, 2) })).length === 1, 'Tháng 2/2025 không nhuận chỉ 28');
  assert((await Attendance.find({ date: monthRange(2026, 12) })).length === 1, 'Tháng 12/2026 không tràn sang 2027');
}

async function scenarioExplainIndexes() {
  console.log('\n[P0.2] explain("executionStats") trước/sau khi tạo index');
  await harness.clearDb();
  const base = await harness.seedBase();
  const uids = [base.admin._id, base.employee._id];
  const dates = [];
  for (let y = 2024; y <= 2027; y++) {
    for (let m = 1; m <= 12; m++) {
      dates.push(`${y}-${String(m).padStart(2, '0')}-01`, `${y}-${String(m).padStart(2, '0')}-15`);
    }
  }
  await Attendance.insertMany(dates.flatMap(date => uids.map(user_id => ({
    user_id, date, check_in_type: 'office',
    verification_status: date.endsWith('01') ? 'pending_review' : 'approved',
    is_flagged: date.endsWith('01'),
  }))));
  await AttendanceAuditLog.insertMany(dates.map(date => ({
    user_id: base.employee._id, user_name: 'QA', date, old_symbol: 'X', new_symbol: 'D',
    reason: 'r', modified_by: base.admin._id, modified_by_name: 'QA Admin',
  })));
  await Expense.insertMany(dates.map(date => ({ user_id: base.employee._id, date, description: 'd', amount: 1000 })));
  const extraUsers = Array.from({ length: 40 }, (_, i) => ({
    employee_code: `IX-${i}`, email: `ix${i}@qa.local`, password_hash: 'x', full_name: `IX ${i}`,
    role: 'employee', is_active: true, employment_status: 'Đang làm việc', is_attendance_exempt: false,
  }));
  await User.insertMany(extraUsers);
  await Holiday.insertMany(dates.map((date, i) => ({ name: `H${i}`, date, end_date: date })));

  const cases = [
    ['Attendance year range', Attendance, { date: yearRange(2026) }],
    ['Attendance flagged', Attendance, { $and: [{ verification_status: 'pending_review' }, { is_flagged: true }] }],
    ['AttendanceAuditLog month', AttendanceAuditLog, { date: { $gte: '2026-02-01', $lt: '2026-03-01' } }],
    ['User active attendance filter', User, { is_active: { $ne: false }, is_attendance_exempt: { $ne: true }, employment_status: { $nin: ['Đã nghỉ việc'] } }],
    ['Expense month range', Expense, { date: monthRange(2026, 2) }],
    ['Request status+type+start_date', Request, { status: 'approved', start_date: monthRange(2026, 2) }],
    ['TimesheetLock month/year/locked', TimesheetLock, { month: 2, year: 2026, is_locked: true }],
    ['Holiday overlap', Holiday, { $or: [{ date: { $gte: '2026-02-01', $lte: '2026-02-28' } }, { end_date: { $gte: '2026-02-01', $lte: '2026-02-28' } }, { date: { $lte: '2026-02-01' }, end_date: { $gte: '2026-02-28' } }] }],
    ['Notification GET list', Notification, { $or: [{ user_id: base.admin._id }, { user_id: null }] }],
  ];
  await TimesheetLock.insertMany([{ user_id: base.admin._id, month: 2, year: 2026, is_locked: true }]);
  await Request.insertMany(dates.map(date => ({
    user_id: base.employee._id, type: 'other', start_date: date,
    status: date.startsWith('2026-02') ? 'approved' : 'pending', reason: 'r',
  })));
  await Notification.insertMany(Array.from({ length: 30 }, (_, i) => ({
    user_id: base.admin._id, title: `N${i}`, message: 'm',
  })));

  // Baseline: bỏ toàn bộ index (trừ _id_) để đo COLLSCAN, sau đó syncIndexes để khôi phục.
  for (const M of [Attendance, AttendanceAuditLog, User, Expense, Request, TimesheetLock, Holiday, Notification]) {
    await M.collection.dropIndexes().catch(() => {});
  }
  const before = {};
  for (const [label, M, filter] of cases) {
    const q = label === 'Notification GET list' ? M.find(filter).sort({ created_at: -1 }).limit(30) : M.find(filter);
    const s = (await q.explain('executionStats')).executionStats;
    before[label] = s.totalDocsExamined;
  }
  await Promise.all([Attendance, AttendanceAuditLog, User, Expense, Request, TimesheetLock, Holiday, Notification]
    .map(M => M.syncIndexes()));

  for (const [label, M, filter] of cases) {
    const q = label === 'Notification GET list' ? M.find(filter).sort({ created_at: -1 }).limit(30) : M.find(filter);
    const explained = await q.explain('executionStats');
    const s = explained.executionStats;
    console.log(`    ${label.padEnd(34)} docsExamined: ${before[label]} -> ${s.totalDocsExamined} (keys=${s.totalKeysExamined})`);
    assert(s.totalDocsExamined <= before[label] && s.totalKeysExamined > 0,
      `${label}: index giảm/tương đương docsExamined và dùng IXSCAN`,
      `docs ${before[label]}->${s.totalDocsExamined}, keys=${s.totalKeysExamined}`);
  }
}

async function scenarioLegacyBackfillAndApiParity() {
  console.log('\n[P0.1-fix] Chuyển tiếp đơn cũ / lỗi gửi thông báo & tương đương API');
  await harness.clearDb();
  const { admin, employee, adminToken, employeeToken } = await harness.seedBase();

  const leader = await User.create({
    employee_code: 'QA-LDR', email: 'qa-ldr@et-test.local', password_hash: 'x',
    full_name: 'QA Leader', role: 'leader', is_active: true,
  });
  const outsider = await User.create({
    employee_code: 'QA-OUT', email: 'qa-out@et-test.local', password_hash: 'x',
    full_name: 'QA Outsider', role: 'leader', department_id: new mongoose.Types.ObjectId(), is_active: true,
  });
  await User.updateOne({ _id: employee._id }, { $set: { manager_id: leader._id } });
  const leaderToken = harness.signToken(leader);
  const outsiderToken = harness.signToken(outsider);

  // 1. Đơn cũ trước nâng cấp: KHÔNG có Notification, KHÔNG có notification_synced
  const legacy = await Request.create({
    user_id: employee._id, type: 'other', start_date: '2026-11-15', reason: 'Đơn cũ chưa có thông báo',
  });
  await Request.updateOne({ _id: legacy._id }, { $unset: { notification_synced: 1 } });

  const monitor = startWriteMonitor();
  const empGet = async () => request(app).get('/api/notifications').set('Authorization', `Bearer ${employeeToken}`);
  const legacyFirst = await empGet();
  const legacySame = await empGet();
  const adminGet = await request(app).get('/api/notifications').set('Authorization', `Bearer ${adminToken}`);
  const leaderGet = await request(app).get('/api/notifications').set('Authorization', `Bearer ${leaderToken}`);
  const outsiderGet = await request(app).get('/api/notifications').set('Authorization', `Bearer ${outsiderToken}`);
  monitor.stop();

  assert(monitor.writes.length === 0, 'GET chiếu đơn legacy vẫn 0 ghi DB', `writes=${monitor.writes.length}`);
  assert(JSON.stringify(legacyFirst.body) === JSON.stringify(legacySame.body),
    'GET lặp lại nhiều lần trả cùng response (không trùng khi retry)');
  assert(legacyFirst.body.notifications.some(n => n.title === '📝 Đã gửi đơn thành công'
    && n.message === 'Đơn "Đơn từ" ngày 2026-11-15 đã được gửi thành công và đang chờ duyệt.'),
    'Đơn cũ chưa có thông báo vẫn xuất hiện cho chủ đơn');
  assert(adminGet.body.notifications.some(n => n.title === '📝 Đơn từ mới cần duyệt: QA Employee'),
    'Admin nhận thông báo duyệt đơn legacy đúng baseline');
  assert(leaderGet.body.notifications.some(n => n.title === '📝 Đơn từ mới cần duyệt: QA Employee'),
    'Leader đúng phạm vi quản lý nhận thông báo duyệt đơn legacy');
  assert(!outsiderGet.body.notifications.some(n => n.title && n.title.includes('QA Employee')),
    'Leader ngoài phạm vi KHÔNG nhận thông báo duyệt đơn (kiểm tra scope người nhận)');

  // 2. Backfill idempotent, không làm đổi response GET
  const bf1 = await backfillRequestNotifications();
  const countAfterBf1 = await Notification.countDocuments({});
  const bf2 = await backfillRequestNotifications();
  assert(bf1.inserted === 3, 'Backfill lần 1 tạo đúng 3 thông báo (owner + admin + leader)', `inserted=${bf1.inserted}`);
  assert(bf2.inserted === 0 && (await Notification.countDocuments({})) === countAfterBf1,
    'Backfill lần 2 không tạo thêm bản ghi nào (idempotent)', `inserted=${bf2.inserted}`);
  const monitorAfter = startWriteMonitor();
  const afterBf = await empGet();
  await empGet();
  monitorAfter.stop();
  assert(monitorAfter.writes.length === 0, 'GET sau backfill vẫn 0 ghi DB', `writes=${monitorAfter.writes.length}`);
  const fingerprint = body => body.notifications.map(n => ({
    title: n.title, message: n.message, is_read: n.is_read, created_at: n.created_at,
  }));
  assert(JSON.stringify(fingerprint(afterBf.body)) === JSON.stringify(fingerprint(legacyFirst.body))
    && afterBf.body.unread_count === legacyFirst.body.unread_count,
    'Response GET trước và sau backfill giống nhau về nội dung/số lượng (không trùng thông báo)');

  // 3. Notification gửi thất bại nhưng đơn vẫn thành công
  const originalUpdateOne = Notification.collection.updateOne.bind(Notification.collection);
  Notification.collection.updateOne = async () => { throw new Error('Simulated Notification failure'); };
  let failedPost;
  try {
    failedPost = await request(app).post('/api/requests')
      .set('Authorization', `Bearer ${employeeToken}`)
      .send({ type: 'other', start_date: '2026-11-20', reason: 'Đơn gửi lỗi thông báo' });
  } finally {
    Notification.collection.updateOne = originalUpdateOne;
  }
  assert(failedPost.status === 201, 'POST /api/requests vẫn 201 khi Notification gửi thất bại', `status=${failedPost.status}`);
  assert(failedPost.body.request.notification_synced === false,
    'Đơn đánh dấu notification_synced=false để backfill cấp lại');
  const failGet = await empGet();
  assert(failGet.body.notifications.some(n => n.title === 'Đã gửi đơn thành công'
    && n.message.includes('2026-11-20')),
    'Thông báo bị mất vẫn hiển thị qua chiếu in-memory');
  const bfFail1 = await backfillRequestNotifications();
  const bfFail2 = await backfillRequestNotifications();
  assert(bfFail1.inserted > 0 && bfFail2.inserted === 0,
    'Backfill cấp lại thông báo bị mất, chạy lại không trùng',
    `inserted=${bfFail1.inserted}/${bfFail2.inserted}`);
  const afterFailBf = await empGet();
  assert(JSON.stringify(fingerprint(afterFailBf.body)) === JSON.stringify(fingerprint(failGet.body))
    && afterFailBf.body.unread_count === failGet.body.unread_count,
    'GET trước/sau backfill khi lỗi gửi thông báo giống nhau về nội dung/số lượng');

  // 4. dateRange: từ chối ký hiệu số học & cận trên đúng cho năm 9999
  assert(JSON.stringify(monthRange(2026, '1e1')) === JSON.stringify(EMPTY_RANGE),
    'monthRange(2026, "1e1") không bị hiểu thành tháng 10');
  assert(JSON.stringify(monthRange('1e3', 1)) === JSON.stringify(EMPTY_RANGE),
    'monthRange("1e3", 1) không bị hiểu thành năm 1000');
  assert(JSON.stringify(monthRange(2026, ' 2 ')) === JSON.stringify(EMPTY_RANGE),
    'monthRange từ chối khoảng trắng/thập phân');
  assert(JSON.stringify(monthRange(2026, '10')) === JSON.stringify({ $gte: '2026-10-01', $lt: '2026-11-01' }),
    'monthRange vẫn nhận chuỗi tháng hợp lệ');
  assert(JSON.stringify(monthRange('2026', '02')) === JSON.stringify({ $gte: '2026-02-01', $lt: '2026-03-01' }),
    'monthRange vẫn nhận năm/tháng dạng chuỗi');
  const dec9999 = monthRange(9999, 12);
  const y9999 = yearRange(9999);
  assert('9999-12-31' >= dec9999.$gte && '9999-12-31' < dec9999.$lt,
    'monthRange(9999,12) cận trên đúng khi so sánh chuỗi', JSON.stringify(dec9999));
  assert('9999-12-31' >= y9999.$gte && '9999-12-31' < y9999.$lt,
    'yearRange(9999) cận trên đúng khi so sánh chuỗi', JSON.stringify(y9999));
  await Attendance.insertMany([
    { user_id: employee._id, date: '2026-10-05', check_in_type: 'office' },
    { user_id: employee._id, date: '9999-12-31', check_in_type: 'office' },
  ]);
  assert((await Attendance.find({ date: monthRange(9999, 12) })).length === 1
    && (await Attendance.find({ date: yearRange(9999) })).length === 1,
    'Truy vấn DB thực tế khớp bản ghi ngày 9999-12-31');
  assert((await Attendance.find({ date: monthRange(2026, '1e1') })).length === 0
    && (await Attendance.find({ date: monthRange(2026, 10) })).length === 1,
    'month=1e1 không khớp tháng 10 trong DB');

  // 5. API tương đương: month mảng 1 phần tử không 500, khớp month scalar
  await Request.insertMany([
    { user_id: employee._id, type: 'other', start_date: '2026-12-03', reason: 'Đơn tháng 12', status: 'approved' },
    { user_id: employee._id, type: 'other', start_date: '2026-11-03', reason: 'Đơn tháng 11', status: 'pending' },
  ]);
  const ids = list => (list || []).map(x => String(x._id)).sort().join(',');
  for (const [label, url, token] of [
    ['/api/requests', '/api/requests?month=2026-12', employeeToken],
    ['/api/requests/pending', '/api/requests/pending?month=2026-12', adminToken],
    ['/api/requests/company', '/api/requests/company?month=2026-12', employeeToken],
  ]) {
    const scalarRes = await request(app).get(url).set('Authorization', `Bearer ${token}`);
    const arrayRes = await request(app).get(url.replace('month=', 'month[]=')).set('Authorization', `Bearer ${token}`);
    assert(scalarRes.status === 200 && arrayRes.status === 200,
      `${label}: month=2026-12 và month[]=2026-12 đều trả 200`,
      `${scalarRes.status}/${arrayRes.status}`);
    assert(ids(scalarRes.body.requests || scalarRes.body) === ids(arrayRes.body.requests || arrayRes.body),
      `${label}: month mảng 1 phần tử trả cùng tập dữ liệu với scalar`);
  }

  await Expense.insertMany([
    { user_id: employee._id, date: '2026-10-05', description: 'Chi tháng 10', amount: 1000 },
    { user_id: employee._id, date: '2026-11-05', description: 'Chi tháng 11', amount: 2000 },
  ]);
  const badMonth = await request(app).get('/api/expenses?month=1e1&year=2026')
    .set('Authorization', `Bearer ${adminToken}`);
  const octMonth = await request(app).get('/api/expenses?month=10&year=2026')
    .set('Authorization', `Bearer ${adminToken}`);
  assert(badMonth.status === 200 && badMonth.body.expenses.length === 0,
    'GET /api/expenses?month=1e1 không khớp tháng 10', `status=${badMonth.status} n=${badMonth.body.expenses?.length}`);
  assert(octMonth.status === 200 && octMonth.body.expenses.length === 1,
    'GET /api/expenses?month=10 vẫn khớp đúng tháng 10');
}

async function main() {
  await harness.start();
  try {
    await scenarioNotificationReadonly();
    await scenarioDateRangeParity();
    await scenarioExplainIndexes();
    await scenarioLegacyBackfillAndApiParity();
  } finally {
    await harness.stop();
  }
  console.log(`\nP0.1+P0.2 DB verification: ${passed} PASS / ${failed} FAIL`);
  if (failed > 0) process.exit(1);
}

main().catch(e => { console.error(e); process.exit(1); });
