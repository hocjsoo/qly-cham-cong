// ==============================================
// tests/security/task4RbacReplay.test.js
// SE-8/SE-9b (task-4): replay HTTP các lỗ chéo quyền đã vá — mock model, không chạm DB thật.
// ==============================================

async function runTask4RbacTests(assert) {
  console.log('\n🛡️ [TEST SUITE: SE-8 RBAC REPLAY (task-4)]');

  const request = require('supertest');
  const jwt = require('jsonwebtoken');
  const app = require('../../src/app');
  const User = require('../../src/models/User');
  const Expense = require('../../src/models/Expense');
  const Project = require('../../src/models/Project');
  const AdvanceFund = require('../../src/models/AdvanceFund');
  const Notification = require('../../src/models/Notification');
  let AuditLog = null;
  try { AuditLog = require('../../src/models/AuditLog'); } catch (_) { AuditLog = null; }

  const JWT_SECRET = process.env.JWT_SECRET || 'et_office_jwt_secret_key_2026_super_secure_test_123456';
  const token = (id) => jwt.sign({ userId: id }, JWT_SECRET, { expiresIn: '1h' });

  const USERS = {
    'u-admin': { _id: 'u-admin', role: 'admin', is_active: true, full_name: 'Admin A' },
    'u-la': { _id: 'u-la', role: 'leader', is_active: true, full_name: 'Leader A', department_ids: ['dept-a'], manager_id: null },
    'u-lb': { _id: 'u-lb', role: 'leader', is_active: true, full_name: 'Leader B', department_ids: ['dept-b'], manager_id: null },
    'u-ea': { _id: 'u-ea', role: 'employee', is_active: true, full_name: 'Emp A', department_ids: ['dept-a'], department_id: 'dept-a', manager_id: 'u-la' },
    'u-eb': { _id: 'u-eb', role: 'employee', is_active: true, full_name: 'Emp B', department_ids: ['dept-b'], department_id: 'dept-b', manager_id: 'u-lb' },
    'u-p1': { _id: 'u-p1', role: 'employee', is_active: true, full_name: 'Trùng Tên', department_ids: ['dept-a'] },
    'u-same': { _id: 'u-same', role: 'employee', is_active: true, full_name: 'Trùng Tên', department_ids: ['dept-b'] },
  };

  const createChain = (data) => {
    const chain = {
      select: () => chain, populate: () => chain, sort: () => chain,
      skip: () => chain, limit: () => chain, lean: () => chain, session: () => chain,
      then: (resolve, reject) => Promise.resolve(typeof data === 'function' ? data() : data).then(resolve, reject),
    };
    return chain;
  };

  const unwrapId = (v) => String((v && v._id) || v);
  const matchLeaderScope = (filter) => {
    const and = filter && filter.$and;
    if (!Array.isArray(and) || and.length < 2) return null;
    const target = USERS[unwrapId(and[0]._id)];
    if (!target) return null;
    const scope = and[1];
    if (scope.role && scope.role.$ne === 'admin' && target.role === 'admin') return null;
    for (const c of (scope.$or || [])) {
      if (c.manager_id && String(target.manager_id || '') === String(c.manager_id)) return { _id: target._id };
      if (c.department_ids && (target.department_ids || []).map(String).some((d) => c.department_ids.$in.map(String).includes(d))) return { _id: target._id };
      if (c.department_id && c.department_id.$in.map(String).includes(String(target.department_id))) return { _id: target._id };
      if (c._id && unwrapId(c._id) === target._id) return { _id: target._id };
    }
    return null;
  };

  const makeExpense = () => ({
    _id: 'exp-t4',
    user_id: { _id: 'u-ea', full_name: 'Emp A' },
    approval_status: 'approved',
    payment_status: 'unpaid',
    amount: 100000,
    description: 'Chi test',
    advanced_by: null,
    paid_to_staff: false,
    paid_to_staff_at: null,
    has_vat_invoice: false,
    payment_note: null,
    paid_by: null,
    paid_at: null,
    save: async function () { return this; },
  });

  const makeProject = () => ({
    _id: 'proj-t4',
    name: 'DA cũ',
    code: 'DA1',
    pm_id: 'u-p1',
    pm_name: 'Trùng Tên',
    save: async function () { return this; },
  });

  const orig = {
    userFindById: User.findById, userFind: User.find, userExists: User.exists,
    expenseFindById: Expense.findById, expenseCreate: Expense.create, expenseFind: Expense.find,
    projectFindById: Project.findById,
    fundFind: AdvanceFund.find, fundCreate: AdvanceFund.create, fundFindById: AdvanceFund.findById,
    notifCreate: Notification.create,
    auditCreate: AuditLog ? AuditLog.create : null,
  };

  let createdExpensePayload = null;
  let fundFilter = null;

  User.findById = (id) => createChain(USERS[String(id)] || null);
  User.find = () => createChain([{ _id: 'u-admin' }]);
  User.exists = async (filter) => matchLeaderScope(filter);
  Expense.findById = () => createChain(() => makeExpense());
  Expense.create = async (payload) => { createdExpensePayload = payload; return { _id: 'exp-new', ...payload }; };
  Expense.find = () => createChain([]);
  Project.findById = () => createChain(() => makeProject());
  AdvanceFund.find = (filter) => { if (filter && filter.date) fundFilter = filter; return createChain([]); };
  AdvanceFund.create = async (payload) => ({ _id: 'fund-t4', ...payload });
  AdvanceFund.findById = () => createChain(() => ({ _id: 'fund-t4' }));
  Notification.create = async () => ({});
  if (AuditLog) AuditLog.create = async () => ({});

  const adminTok = token('u-admin');
  const leaderATok = token('u-la');
  const leaderBTok = token('u-lb');
  const empATok = token('u-ea');
  const pmTok = token('u-p1');
  const sameNameTok = token('u-same');

  try {
    // TC-SE8-01/02: leader ngoài admin không duyệt/từ chối đính chính (route admin-only)
    const corrApprove = await request(app).put('/api/corrections/corr-t4/approve')
      .set('Authorization', `Bearer ${leaderBTok}`).send({});
    assert(corrApprove.status === 403, 'TC-SE8-01: Leader duyệt đính chính -> 403 (SE-8 correction route admin-only)');

    const corrReject = await request(app).put('/api/corrections/corr-t4/reject')
      .set('Authorization', `Bearer ${leaderBTok}`).send({ reviewer_note: 'Không hợp lệ' });
    assert(corrReject.status === 403, 'TC-SE8-02: Leader từ chối đính chính -> 403');

    // TC-SE8-03/04: leader phòng khác toggleStaffPaid/updateAdvancedBy trên khoản của Emp A -> 403
    const staffPaidCross = await request(app).put('/api/expenses/exp-t4/staff-paid')
      .set('Authorization', `Bearer ${leaderBTok}`).send({ paid_to_staff: true });
    assert(staffPaidCross.status === 403, 'TC-SE8-03: Leader phòng khác đánh dấu đã trả người chi -> 403 (canManageUserId)');

    const advByCross = await request(app).put('/api/expenses/exp-t4/advanced-by')
      .set('Authorization', `Bearer ${leaderBTok}`).send({ advanced_by: 'u-eb' });
    assert(advByCross.status === 403, 'TC-SE8-04: Leader phòng khác chuyển người ứng -> 403 (canManageUserId)');

    // TC-SE8-05/06: leader đúng phạm vi vẫn thao tác được (regression)
    const staffPaidOwn = await request(app).put('/api/expenses/exp-t4/staff-paid')
      .set('Authorization', `Bearer ${leaderATok}`).send({ paid_to_staff: true });
    assert(staffPaidOwn.status === 200, 'TC-SE8-05: Leader đúng phạm vi staff-paid -> 200');

    const advByOwn = await request(app).put('/api/expenses/exp-t4/advanced-by')
      .set('Authorization', `Bearer ${leaderATok}`).send({ advanced_by: 'u-eb' });
    assert(advByOwn.status === 200, 'TC-SE8-06: Leader đúng phạm vi chuyển người ứng -> 200');

    // TC-SE8-07: admin không đổi (regression)
    const staffPaidAdmin = await request(app).put('/api/expenses/exp-t4/staff-paid')
      .set('Authorization', `Bearer ${adminTok}`).send({ paid_to_staff: true });
    assert(staffPaidAdmin.status === 200, 'TC-SE8-07: Admin staff-paid -> 200');

    // TC-SE8-08/09: POST /funds admin-only
    const fundByLeader = await request(app).post('/api/funds')
      .set('Authorization', `Bearer ${leaderBTok}`)
      .send({ date: '2026-12-11', amount: 1000000, holder_id: 'u-admin' });
    assert(fundByLeader.status === 403, 'TC-SE8-08: Leader nạp quỹ -> 403 (POST /funds admin-only)');

    const fundByAdmin = await request(app).post('/api/funds')
      .set('Authorization', `Bearer ${adminTok}`)
      .send({ date: '2026-12-11', amount: 1000000, holder_id: 'u-admin' });
    assert(fundByAdmin.status === 201, 'TC-SE8-09: Admin nạp quỹ -> 201');

    // TC-SE8-10/11: PM check chỉ pm_id — trùng tên khác id bị chặn, đúng pm_id qua
    const sameNamePut = await request(app).put('/api/projects/proj-t4')
      .set('Authorization', `Bearer ${sameNameTok}`).send({ name: 'DA bị sửa lén' });
    assert(sameNamePut.status === 403, 'TC-SE8-10: User trùng tên PM nhưng khác id sửa dự án -> 403 (bỏ khớp pm_name)');

    const pmPut = await request(app).put('/api/projects/proj-t4')
      .set('Authorization', `Bearer ${pmTok}`).send({ name: 'DA mới' });
    assert(pmPut.status === 200, 'TC-SE8-11: Đúng PM theo pm_id sửa dự án -> 200');

    // TC-SE8-12: employee tự tạo không đặt được advanced_by/paid_to_staff (strip theo role)
    createdExpensePayload = null;
    const empCreate = await request(app).post('/api/expenses')
      .set('Authorization', `Bearer ${empATok}`)
      .send({ date: '2026-12-11', description: 'Chi tự tạo', amount: 50000, advanced_by: 'u-eb', paid_to_staff: true });
    assert(empCreate.status === 201
      && createdExpensePayload && createdExpensePayload.advanced_by === null && createdExpensePayload.paid_to_staff === false,
      'TC-SE8-12: Employee tạo chi kèm advanced_by/paid_to_staff -> bị strip (null/false)');

    // TC-SE8-13: admin tạo thay vẫn đặt được người ứng (strip chỉ áp employee)
    createdExpensePayload = null;
    const adminCreate = await request(app).post('/api/expenses')
      .set('Authorization', `Bearer ${adminTok}`)
      .send({ date: '2026-12-11', description: 'Chi admin tạo', amount: 50000, advanced_by: 'u-eb', paid_to_staff: true });
    assert(adminCreate.status === 201
      && createdExpensePayload && createdExpensePayload.advanced_by === 'u-eb' && createdExpensePayload.paid_to_staff === true,
      'TC-SE8-13: Admin tạo chi vẫn đặt advanced_by/paid_to_staff được');

    // TC-SE9B-01: year=.* không match-all — khoảng ngày $gte/$lt rỗng thay cho $regex
    fundFilter = null;
    const fundList = await request(app).get('/api/funds?year=.*')
      .set('Authorization', `Bearer ${empATok}`);
    assert(fundList.status === 200
      && fundFilter && fundFilter.date && !fundFilter.date.$regex
      && fundFilter.date.$gte === fundFilter.date.$lt,
      'TC-SE9B-01: GET /funds?year=.* -> range $gte/$lt rỗng (không match-all)');

    // TC-SE9B-02: payment_note object -> 400 thay vì crash .trim() khi markAsPaid
    const payObj = await request(app).put('/api/expenses/exp-t4/pay')
      .set('Authorization', `Bearer ${adminTok}`)
      .send({ payment_status: 'paid', payment_note: { $gt: '' } });
    assert(payObj.status === 400, 'TC-SE9B-02: markAsPaid payment_note object -> 400');
  } finally {
    User.findById = orig.userFindById; User.find = orig.userFind; User.exists = orig.userExists;
    Expense.findById = orig.expenseFindById; Expense.create = orig.expenseCreate; Expense.find = orig.expenseFind;
    Project.findById = orig.projectFindById;
    AdvanceFund.find = orig.fundFind; AdvanceFund.create = orig.fundCreate; AdvanceFund.findById = orig.fundFindById;
    Notification.create = orig.notifCreate;
    if (AuditLog && orig.auditCreate) AuditLog.create = orig.auditCreate;
  }
}

module.exports = runTask4RbacTests;
