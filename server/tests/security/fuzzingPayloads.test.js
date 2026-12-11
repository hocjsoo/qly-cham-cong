// ==============================================
// tests/security/fuzzingPayloads.test.js
// Kiểm thử Dữ liệu Rác, Biên Độ, Fuzzing & Chống Tấn Công (Adversarial Security Fuzzing)
// ==============================================

function validateGPSInput(lat, lng) {
  if (lat === null || lat === undefined || lng === null || lng === undefined) {
    return { valid: false, error: 'GPS bắt buộc để chấm công.' };
  }
  const numLat = parseFloat(lat);
  const numLng = parseFloat(lng);

  if (isNaN(numLat) || isNaN(numLng) || !isFinite(numLat) || !isFinite(numLng)) {
    return { valid: false, error: 'Tọa độ GPS không hợp lệ (không phải số thực).' };
  }
  if (numLat < -90 || numLat > 90) {
    return { valid: false, error: 'Vĩ độ GPS phải nằm trong khoảng từ -90 đến +90 độ.' };
  }
  if (numLng < -180 || numLng > 180) {
    return { valid: false, error: 'Kinh độ GPS phải nằm trong khoảng từ -180 đến +180 độ.' };
  }
  return { valid: true, lat: numLat, lng: numLng };
}

function sanitizeAuthInput(email, password) {
  // Chống NoSQL Injection (ví dụ { "$ne": null } hoặc { "$gt": "" })
  if (typeof email !== 'string' || typeof password !== 'string') {
    return { valid: false, error: 'Email và mật khẩu phải là chuỗi ký tự hợp lệ (String).' };
  }
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail.includes('@') || cleanEmail.length > 254) {
    return { valid: false, error: 'Định dạng email không hợp lệ.' };
  }
  return { valid: true, email: cleanEmail };
}

function validateLeaveRequestPayload(payload) {
  const { type, start_date, end_date, reason } = payload;
  if (!type || !start_date || !reason) {
    return { valid: false, error: 'Thiếu thông tin bắt buộc.' };
  }
  if (typeof reason !== 'string' || reason.trim().length < 3) {
    return { valid: false, error: 'Lý do quá ngắn.' };
  }
  if (reason.length > 2000) {
    return { valid: false, error: 'Lý do vượt quá giới hạn cho phép (tối đa 2000 ký tự).' };
  }

  // Kiểm tra ngày bắt đầu <= ngày kết thúc
  const start = new Date(start_date);
  const end = new Date(end_date || start_date);
  if (isNaN(start.getTime()) || isNaN(end.getTime())) {
    return { valid: false, error: 'Định dạng ngày không hợp lệ (YYYY-MM-DD).' };
  }
  if (end < start) {
    return { valid: false, error: 'Ngày kết thúc không được nhỏ hơn ngày bắt đầu.' };
  }

  return { valid: true };
}

async function runFuzzingTests(assert) {
  console.log('\n🛡️ [TEST SUITE: ADVERSARIAL FUZZING & INJECTION RESISTANCE]');

  // TC-FUZZ-01: GPS dạng chuỗi chữ "mười độ"
  const g1 = validateGPSInput('mười độ', 'một trăm độ');
  assert(g1.valid === false && g1.error.includes('không phải số thực'),
    'TC-FUZZ-01: Chặn GPS dạng chuỗi chữ "mười độ"');

  // TC-FUZZ-02: GPS null hoặc undefined
  const g2 = validateGPSInput(null, undefined);
  assert(g2.valid === false && g2.error.includes('GPS bắt buộc'),
    'TC-FUZZ-02: Chặn GPS null/undefined');

  // TC-FUZZ-03: GPS vượt quá biên độ trái đất (Vĩ độ 9999.9999 độ)
  const g3 = validateGPSInput(9999.9999, 106.7009);
  assert(g3.valid === false && g3.error.includes('-90 đến +90'),
    'TC-FUZZ-03: Chặn vĩ độ phi lý 9999.9999 độ (vượt ngoài phạm vi -90 đến 90)');

  // TC-FUZZ-04: GPS kinh độ vượt ngoài -180 đến +180 độ
  const g4 = validateGPSInput(10.7769, -999.999);
  assert(g4.valid === false && g4.error.includes('-180 đến +180'),
    'TC-FUZZ-04: Chặn kinh độ phi lý -999.999 độ');

  // TC-FUZZ-05: NoSQL Injection Object vào Email đăng nhập { "$ne": null }
  const auth1 = sanitizeAuthInput({ "$ne": null }, 'password123');
  assert(auth1.valid === false && auth1.error.includes('phải là chuỗi'),
    'TC-FUZZ-05: Chặn NoSQL Injection Object {$ne: null} vào trường Email');

  // TC-FUZZ-06: Đơn nghỉ phép có ngày kết thúc trước ngày bắt đầu (2026-08-20 -> 2026-08-10)
  const req1 = validateLeaveRequestPayload({
    type: 'annual_leave',
    start_date: '2026-08-20',
    end_date: '2026-08-10',
    reason: 'Xin nghỉ phép nghịch lý'
  });
  assert(req1.valid === false && req1.error.includes('không được nhỏ hơn'),
    'TC-FUZZ-06: Chặn đơn nghỉ phép có ngày kết thúc < ngày bắt đầu');

  // TC-FUZZ-07: Payload lý do quá lớn (DDoS Buffer Attack > 10,000 ký tự)
  const hugeReason = 'A'.repeat(10000);
  const req2 = validateLeaveRequestPayload({
    type: 'annual_leave',
    start_date: '2026-08-20',
    end_date: '2026-08-20',
    reason: hugeReason
  });
  assert(req2.valid === false && req2.error.includes('vượt quá giới hạn'),
    'TC-FUZZ-07: Chặn payload tràn bộ nhớ (Reason vượt quá 2000 ký tự)');

  // ---------- BE2-2/SE-9: replay HTTP thật (mock model, không chạm DB) ----------
  const request = require('supertest');
  const jwt = require('jsonwebtoken');
  const app = require('../../src/app');
  const User = require('../../src/models/User');
  const Expense = require('../../src/models/Expense');
  const Project = require('../../src/models/Project');
  const Attendance = require('../../src/models/Attendance');
  const Correction = require('../../src/models/Correction');
  const JWT_SECRET = process.env.JWT_SECRET || 'et_office_jwt_secret_key_2026_super_secure_test_123456';

  const adminUser = { _id: 'be2-admin', role: 'admin', is_active: true, full_name: 'BE2 Admin' };
  const empUser = { _id: 'be2-emp', role: 'employee', is_active: true, full_name: 'BE2 Emp' };
  const adminToken = jwt.sign({ userId: 'be2-admin' }, JWT_SECRET, { expiresIn: '1h' });
  const empToken = jwt.sign({ userId: 'be2-emp' }, JWT_SECRET, { expiresIn: '1h' });

  const createChain = (data) => {
    const chain = {
      select: () => chain, populate: () => chain, sort: () => chain,
      skip: () => chain, limit: () => chain, lean: () => chain, session: () => chain,
      then: (resolve, reject) => Promise.resolve(typeof data === 'function' ? data() : data).then(resolve, reject),
    };
    return chain;
  };

  const orig = {
    userFindById: User.findById,
    expenseFind: Expense.find,
    expenseCount: Expense.countDocuments,
    projectFind: Project.find,
    attFindOne: Attendance.findOne,
    attFindById: Attendance.findById,
    corrCreate: Correction.create,
  };
  let expenseFilter = null;
  let projectFilter = null;
  User.findById = (id) => createChain(String(id) === 'be2-emp' ? empUser : adminUser);
  Expense.find = (filter) => { if (!expenseFilter) expenseFilter = filter; return createChain([]); };
  Expense.countDocuments = async () => 0;
  Project.find = (filter) => { projectFilter = filter; return createChain([]); };
  Attendance.findOne = () => createChain(null);
  Attendance.findById = () => createChain({
    _id: 'att-be2', is_overnight: true, ot_status: 'pending_approval',
    ot_hours_proposed: 2, date: '2026-12-03', user_id: 'be2-emp',
  });
  Correction.create = async (payload) => ({ _id: 'corr-be2', ...payload });

  try {
    const loginObjEmail = await request(app).post('/api/auth/login')
      .send({ email: { $gt: '' }, password: 'x' });
    assert(loginObjEmail.status === 400,
      'TC-FUZZ-08: Login email object {$gt:""} -> 400 (không 500/match-all)');

    const loginObjPass = await request(app).post('/api/auth/login')
      .send({ email: 'a@b.c', password: { $gt: '' } });
    assert(loginObjPass.status === 400,
      'TC-FUZZ-09: Login password object -> 400');

    const expSearchDotStar = await request(app).get('/api/expenses')
      .query({ search: '.*' }).set('Authorization', `Bearer ${adminToken}`);
    assert(expSearchDotStar.status === 200 && expenseFilter
      && expenseFilter.description && expenseFilter.description.$regex === '\\.\\*',
      'TC-FUZZ-10: Expense search .* chỉ khớp literal (regex đã escape)');

    expenseFilter = null;
    const expSearchBracket = await request(app).get('/api/expenses')
      .query({ search: '[' }).set('Authorization', `Bearer ${adminToken}`);
    assert(expSearchBracket.status === 200 && expenseFilter
      && expenseFilter.description && expenseFilter.description.$regex === '\\[',
      'TC-FUZZ-11: Expense search [ -> 200, regex escape không 500');

    expenseFilter = null;
    const expSearchQuant = await request(app).get('/api/expenses')
      .query({ search: 'a{99999}' }).set('Authorization', `Bearer ${adminToken}`);
    assert(expSearchQuant.status === 200 && expenseFilter
      && expenseFilter.description && expenseFilter.description.$regex === 'a\\{99999\\}',
      'TC-FUZZ-12: Expense search a{99999} -> 200 literal, không treo/500');

    const expSearchObj = await request(app).get('/api/expenses?search[$gt]=x')
      .set('Authorization', `Bearer ${adminToken}`);
    assert(expSearchObj.status === 400,
      'TC-FUZZ-13: Expense search dạng object -> 400');

    const projSearch = await request(app).get('/api/projects')
      .query({ search: '.*' }).set('Authorization', `Bearer ${adminToken}`);
    assert(projSearch.status === 200 && projectFilter && Array.isArray(projectFilter.$or)
      && projectFilter.$or[0].name.$regex === '\\.\\*',
      'TC-FUZZ-14: Project search .* chỉ khớp literal (regex đã escape)');

    const projSearchObj = await request(app).get('/api/projects?search[$gt]=x')
      .set('Authorization', `Bearer ${adminToken}`);
    assert(projSearchObj.status === 400,
      'TC-FUZZ-15: Project search dạng object -> 400');

    const historyObj = await request(app).get('/api/attendance/history?user_id[$gt]=x')
      .set('Authorization', `Bearer ${adminToken}`);
    assert(historyObj.status === 400,
      'TC-FUZZ-16: History user_id dạng object -> 400 thay vì match-all');

    const corrInverted = await request(app).post('/api/corrections')
      .set('Authorization', `Bearer ${empToken}`)
      .send({
        date: '2026-12-03', field: 'check_out', reason: 'sai giờ ra',
        proposed_check_in: '2026-12-03T18:00:00+07:00',
        proposed_check_out: '2026-12-03T09:00:00+07:00',
      });
    assert(corrInverted.status === 400,
      'TC-FUZZ-17: Correction giờ ra trước giờ vào -> 400');

    const corrValid = await request(app).post('/api/corrections')
      .set('Authorization', `Bearer ${empToken}`)
      .send({
        date: '2026-12-03', field: 'check_out', reason: 'sai giờ ra',
        proposed_check_in: '2026-12-03T09:00:00+07:00',
        proposed_check_out: '2026-12-03T18:00:00+07:00',
      });
    assert(corrValid.status === 201,
      'TC-FUZZ-18: Correction giờ hợp lệ -> 201 (không chặn nhầm)');

    const expCreateObj = await request(app).post('/api/expenses')
      .set('Authorization', `Bearer ${empToken}`)
      .send({ date: '2026-12-01', description: { $gt: '' }, amount: 100 });
    assert(expCreateObj.status === 400,
      'TC-FUZZ-19: Expense create description object -> 400 thay vì 500');

    const expUpdateObj = await request(app).put('/api/expenses/exp-be2-1')
      .set('Authorization', `Bearer ${empToken}`)
      .send({ date: { $gt: '' } });
    assert(expUpdateObj.status === 400,
      'TC-FUZZ-20: Expense update date object -> 400 thay vì 500');

    const corrRejectObj = await request(app).put('/api/corrections/corr-be2/reject')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reviewer_note: { $gt: '' } });
    assert(corrRejectObj.status === 400,
      'TC-FUZZ-21: Reject correction reviewer_note object -> 400 (không treo ngoài try)');

    const projCreateObj = await request(app).post('/api/projects')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: { $gt: '' } });
    assert(projCreateObj.status === 400,
      'TC-FUZZ-22: Create project name object -> 400 (không treo ngoài try)');

    const approveOtObj = await request(app).put('/api/attendance/att-be2/approve-ot')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ approved_hours: 5, adjustment_reason: { $gt: '' } });
    assert(approveOtObj.status === 400,
      'TC-FUZZ-23: Approve OT adjustment_reason object -> 400 thay vì crash .trim()');

    const approveExpObj = await request(app).put('/api/expenses/exp-be2-1/approve')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'rejected', rejection_reason: { $gt: '' } });
    assert(approveExpObj.status === 400,
      'TC-FUZZ-24: Approve expense rejection_reason object -> 400 thay vì crash .trim()');

    const changePwObj = await request(app).post('/api/auth/change-password')
      .set('Authorization', `Bearer ${empToken}`)
      .send({ currentPassword: 'secret-old', newPassword: { $gt: '' } });
    assert(changePwObj.status === 400,
      'TC-FUZZ-25: Change-password newPassword object -> 400 thay vì lọt qua length/bcrypt 500');

    // --- Residual BE2-2 gộp task-5: guard typeof ở đầu handler, trước mọi DB call ---
    const approveOtNoteObj = await request(app).put('/api/attendance/att-be2/approve-ot')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reviewer_note: { $gt: '' } });
    assert(approveOtNoteObj.status === 400,
      'TC-FUZZ-26: Approve OT reviewer_note object -> 400 (guard đầu handler)');

    const rejectOtNoteObj = await request(app).put('/api/attendance/att-be2/reject-ot')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reviewer_note: { $gt: '' } });
    assert(rejectOtNoteObj.status === 400,
      'TC-FUZZ-27: Reject OT reviewer_note object -> 400 thay vì 500 trong try');

    const projCodeObj = await request(app).post('/api/projects')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Dự án hợp lệ', code: { $gt: '' } });
    assert(projCodeObj.status === 400,
      'TC-FUZZ-28: Create project field phụ (code) object -> 400');

    const corrApproveNoteObj = await request(app).put('/api/corrections/corr-be2/approve')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reviewer_note: { $gt: '' } });
    assert(corrApproveNoteObj.status === 400,
      'TC-FUZZ-29: Approve correction reviewer_note object -> 400');

    const projNoteObj = await request(app).post('/api/projects')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Dự án hợp lệ', note: ['x'] });
    assert(projNoteObj.status === 400,
      'TC-FUZZ-30: Create project note dạng array -> 400');
  } finally {
    User.findById = orig.userFindById;
    Expense.find = orig.expenseFind;
    Expense.countDocuments = orig.expenseCount;
    Project.find = orig.projectFind;
    Attendance.findOne = orig.attFindOne;
    Attendance.findById = orig.attFindById;
    Correction.create = orig.corrCreate;
  }
}

module.exports = runFuzzingTests;
