// ==============================================
// tests/unit/companyRequestsPrivacy.test.js
// Bảng đơn công khai toàn công ty (09/12/2026): ai cũng xem được đơn ĐÃ DUYỆT của nhau,
// nhưng KHÔNG lộ lý do nhạy cảm / ảnh minh chứng / snapshot / thông tin xe.
// ==============================================

const fs = require('fs');
const path = require('path');
const Request = require('../../src/models/Request');
const { getCompanyRequests } = require('../../src/controllers/requestController');

// Chain giả lập Mongoose: find().populate().populate().sort() -> thenable
const createChain = (data) => {
  const chain = {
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

const baseRequest = (overrides) => ({
  _id: 'req_1',
  type: 'annual_leave',
  start_date: '2026-12-04',
  end_date: '2026-12-05',
  start_time: null,
  end_time: null,
  status: 'approved',
  reason: 'Về quê có việc gia đình',
  reason_category: null,
  project_name: 'ET Riverside',
  attachment_url: 'data:image/png;base64,secret',
  snapshot_before: { attendance_records: [] },
  proposed_vehicle_info: 'Xe máy 29A-12345',
  approved_at: new Date('2026-12-03T10:00:00+07:00'),
  user_id: {
    full_name: 'Nguyễn Văn A',
    avatar_url: null,
    employee_code: 'NS-001',
    position: 'KTS',
    department_id: { name: 'Kiến trúc' },
  },
  ...overrides,
});

async function runCompanyRequestsPrivacyTests(assert) {
  console.log('\n🌐 [TEST SUITE: BẢNG ĐƠN CÔNG KHAI — QUYỀN RIÊNG TƯ]');

  const originalFind = Request.find;
  const originalCount = Request.countDocuments;
  let capturedFilter = null;

  try {
    const rows = [
      baseRequest({ _id: 'req_annual' }),
      baseRequest({
        _id: 'req_sick',
        type: 'sick_leave',
        reason: 'Bị sốt xuất huyết, có giấy bác sĩ',
        reason_category: null,
      }),
      baseRequest({
        _id: 'req_special',
        type: 'special_leave',
        reason: 'Đưa mẹ đi viện',
        reason_category: 'funeral',
      }),
      baseRequest({
        _id: 'req_trip',
        type: 'business_trip',
        reason: 'Khảo sát công trình',
      }),
    ];

    Request.find = (filter) => {
      capturedFilter = filter;
      return createChain(rows);
    };
    Request.countDocuments = async () => rows.length;

    const res = {
      payload: null,
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(data) { this.payload = data; return this; },
    };

    await getCompanyRequests({ query: { month: '2026-12' } }, res);

    const items = Array.isArray(res.payload) ? res.payload : res.payload?.requests;
    assert(res.statusCode === 200 && Array.isArray(items) && items.length === 4,
      'TC-COMPANY-01: GET bảng đơn công khai trả danh sách đơn của toàn công ty');

    assert(capturedFilter && capturedFilter.status === 'approved'
      && capturedFilter.start_date.$gte === '2026-12-01' && capturedFilter.start_date.$lt === '2027-01-01',
      'TC-COMPANY-02: Chỉ lấy đơn ĐÃ DUYỆT trong tháng được chọn (đơn chờ/từ chối không công khai)');

    const annual = items.find(i => i.id === 'req_annual');
    assert(annual.reason === 'Về quê có việc gia đình' && annual.reason_hidden === false,
      'TC-COMPANY-03: Đơn không nhạy cảm vẫn hiện lý do để mọi người biết');

    const sick = items.find(i => i.id === 'req_sick');
    assert(sick.reason === null && sick.reason_hidden === true,
      'TC-COMPANY-04: Đơn nghỉ ốm ẩn lý do chi tiết (thông tin sức khỏe)');

    const special = items.find(i => i.id === 'req_special');
    assert(special.reason === null && special.reason_hidden === true && special.reason_category_label === null,
      'TC-COMPANY-05: Đơn việc riêng (hỷ/tang) ẩn cả lý do lẫn lý do cụ thể');

    const trip = items.find(i => i.id === 'req_trip');
    assert(trip.project_name === 'ET Riverside' && trip.reason === 'Khảo sát công trình',
      'TC-COMPANY-06: Đơn công tác hiện tên dự án + lý do');

    assert(items.every(i => !('attachment_url' in i) && !('snapshot_before' in i) && !('proposed_vehicle_info' in i)),
      'TC-COMPANY-07: Không trả ảnh minh chứng, snapshot hay thông tin xe ra bảng công khai');

    // Route: mọi nhân sự đã đăng nhập đều gọi được, KHÔNG có requireRole
    const routesSource = fs.readFileSync(path.resolve(__dirname, '../../src/routes/request.routes.js'), 'utf8');
    assert(routesSource.includes("router.get('/company', getCompanyRequests);"),
      'TC-COMPANY-08: Route /api/requests/company mở cho mọi nhân sự đã đăng nhập (không requireRole)');
  } finally {
    Request.find = originalFind;
    Request.countDocuments = originalCount;
  }
}

module.exports = runCompanyRequestsPrivacyTests;
