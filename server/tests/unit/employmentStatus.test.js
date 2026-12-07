// ==============================================
// tests/unit/employmentStatus.test.js
// Kiểm thử trạng thái nhân sự "Tạm nghỉ" (yêu cầu khách 06/12/2026):
// phân loại đúng, không lẫn vào "đã nghỉ việc", và các bộ lọc nhân sự đồng bộ
// ==============================================

const fs = require('fs');
const path = require('path');
const {
  INACTIVE_EMPLOYMENT_STATUSES,
  isInactiveEmploymentStatus,
  isResignedEmploymentStatus,
  getActiveEmploymentFilter,
} = require('../../src/utils/employmentStatus');

const read = rel => fs.readFileSync(path.resolve(__dirname, rel), 'utf8');

// Lấy đúng 2 hàm normalize trong StaffPage.jsx để test hành vi thật (không copy tay mô hình)
const loadClientNormalizeStatus = () => {
  const src = read('../../../client/src/pages/StaffPage.jsx');
  const grab = name => {
    const start = src.indexOf(`const ${name} = `);
    const end = src.indexOf('\n  };', start);
    if (start < 0 || end < 0) throw new Error(`Không tìm thấy ${name} trong StaffPage.jsx`);
    return src.slice(start, end + '\n  };'.length);
  };
  return new Function(`${grab('normalizeStr')}\n${grab('normalizeStatus')}\nreturn normalizeStatus;`)();
};

function runEmploymentStatusTests(assert) {
  console.log('\n🟠 [TEST SUITE: TRẠNG THÁI NHÂN SỰ "TẠM NGHỈ"]');

  const VARIANTS = ['Tạm nghỉ', 'Tam nghi'];

  // TC-ES-01: Tạm nghỉ là trạng thái tạm thời (không tính đang làm việc) ở cả 2 dạng lưu
  assert(
    VARIANTS.every(v => isInactiveEmploymentStatus(v)) &&
      VARIANTS.every(v => INACTIVE_EMPLOYMENT_STATUSES.includes(v)),
    'TC-ES-01: "Tạm nghỉ"/"Tam nghi" được xếp vào nhóm trạng thái tạm thời (không làm việc)'
  );

  // TC-ES-02: Tạm nghỉ KHÔNG bị coi là đã nghỉ việc; phân loại cũ không đổi
  assert(
    VARIANTS.every(v => !isResignedEmploymentStatus(v)) &&
      isResignedEmploymentStatus('Đã nghỉ việc') &&
      !isInactiveEmploymentStatus('Đang làm việc') &&
      isInactiveEmploymentStatus('Nghỉ thai sản'),
    'TC-ES-02: Tạm nghỉ không lẫn vào "đã nghỉ việc"; phân loại Đang làm việc/Đã nghỉ việc/Nghỉ thai sản giữ nguyên'
  );

  // TC-ES-03: bộ lọc nhân sự đang làm việc (Bảng công, chốt công T1–T5) loại Tạm nghỉ
  const activeFilter = getActiveEmploymentFilter();
  assert(
    VARIANTS.every(v => activeFilter.employment_status.$nin.includes(v)) &&
      activeFilter.is_active.$ne === false,
    'TC-ES-03: getActiveEmploymentFilter loại Tạm nghỉ khỏi danh sách nhân sự đang làm việc'
  );

  // TC-ES-04: các controller dùng danh sách nhúng (Dashboard/Báo cáo/Xuất Excel/Phép/Thông báo) cũng phải loại Tạm nghỉ
  const serverLists = {
    '../../src/controllers/dashboardController.js': 1,
    '../../src/controllers/reportController.js': 3,
    '../../src/controllers/exportController.js': 1,
    '../../src/controllers/leaveBalanceController.js': 1,
    '../../src/controllers/announcementController.js': 1,
  };
  assert(
    Object.entries(serverLists).every(([file, min]) =>
      (read(file).match(/'Tạm nghỉ', 'Tam nghi'\]/g) || []).length >= min),
    'TC-ES-04: 7 bộ lọc nhân sự nhúng phía server đều đã bổ sung Tạm nghỉ (chống lệch danh sách)'
  );

  // TC-ES-05: phía client — Tạm nghỉ tách khỏi "đã nghỉ việc", kể cả chuỗi chứa "nghi viec"
  const normalizeStatus = loadClientNormalizeStatus();
  assert(
    normalizeStatus('Tạm nghỉ') === 'tam_nghi' &&
      normalizeStatus('Tam nghi') === 'tam_nghi' &&
      normalizeStatus('Tạm nghỉ việc') === 'tam_nghi' &&
      normalizeStatus('Đã nghỉ việc') === 'da_nghi_viec' &&
      normalizeStatus('Da nghi viec') === 'da_nghi_viec' &&
      normalizeStatus('Đang làm việc') === 'dang_lam_viec' &&
      normalizeStatus('') === 'dang_lam_viec' &&
      normalizeStatus('Nghỉ ốm') === 'nghi_om' &&
      normalizeStatus('Nghỉ thai sản') === 'nghi_thai_san',
    'TC-ES-05: StaffPage normalizeStatus — Tạm nghỉ không bị nhầm thành đã nghỉ việc, các trạng thái cũ không đổi'
  );

  // TC-ES-06: có option lọc + có thể chọn trong form thêm/sửa nhân sự
  const staffPage = read('../../../client/src/pages/StaffPage.jsx');
  const staffForm = read('../../../client/src/components/staff/StaffFormModal.jsx');
  assert(
    staffPage.includes('<option value="Tam nghi">🟠 Tạm nghỉ ({tempRestCount})</option>') &&
      staffPage.includes("filterStatus === 'Tam nghi'") &&
      staffPage.includes("'Tạm nghỉ': 'badge--warning'") &&
      staffForm.includes('<option value="Tạm nghỉ">'),
    'TC-ES-06: Bộ lọc Trạng thái có mục Tạm nghỉ và form nhân sự chọn được trạng thái Tạm nghỉ'
  );
}

module.exports = runEmploymentStatusTests;
