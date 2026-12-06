// utils/requestTypes.js — Danh mục loại đơn từ (Nguồn duy nhất phía server)
// Theo Quy chế tiền lương ET-HR-2027 (Đ.8, Đ.9, Đ.10, Đ.12, Đ.14)
// và đặc tả đơn từ 3 nhóm của khách (06/12/2026).
//
// 16 loại: 12 loại cũ (giữ nguyên để không phải migrate dữ liệu) + 4 loại mới
// (special_leave / maternity_leave / compensatory_leave / night_shift).
// rev: phiên bản quy định — khi tăng, bản ghi đè cũ trong SystemSetting.request_guidelines
// sẽ bị bỏ để client dùng mặc định mới (xem systemSettingController).

const REQUEST_TYPE_GROUPS = [
  { key: 'leave', label: 'Nghỉ phép & Chế độ', order: 1 },
  { key: 'work', label: 'Công tác, WFH & Thay đổi lịch', order: 2 },
  { key: 'attendance', label: 'Giải trình & Chấm công', order: 3 },
  { key: 'other', label: 'Khác', order: 4 },
];

// rev 2 = đồng bộ Quy chế ET-HR-2027 (06/12/2026)
const REQUEST_TYPES = {
  annual_leave: {
    group: 'leave', category: 'paid_leave', symbol: 'P', rev: 2,
    label: 'Nghỉ phép năm (P)',
  },
  sick_leave: {
    group: 'leave', category: 'paid_leave', symbol: 'O', rev: 2,
    label: 'Nghỉ ốm (O)',
  },
  unpaid_leave: {
    group: 'leave', category: 'unpaid_leave', symbol: 'KL', rev: 2,
    label: 'Nghỉ không lương (KL)',
  },
  special_leave: {
    group: 'leave', category: 'paid_leave', symbol: 'VR', rev: 2,
    label: 'Nghỉ Hỷ/Tang/Việc riêng (VR)',
    reasonCategories: {
      marriage_self: { label: 'Bản thân kết hôn — 03 ngày', days: 3 },
      marriage_child: { label: 'Con kết hôn — 01 ngày', days: 1 },
      funeral: { label: 'Tang lễ — 03 ngày', days: 3 },
    },
  },
  maternity_leave: {
    group: 'leave', category: 'paid_leave', symbol: 'TS', rev: 2,
    label: 'Thai sản/Khám thai/Dưỡng sức (TS)',
    reasonCategories: {
      maternity: { label: 'Thai sản' },
      prenatal_check: { label: 'Khám thai' },
      recuperation: { label: 'Dưỡng sức' },
    },
  },
  business_trip: {
    group: 'work', category: 'trip', symbol: 'CT1', rev: 2,
    label: 'CT trong nước (CT1)',
  },
  foreign_trip: {
    group: 'work', category: 'trip', symbol: 'CT2', rev: 2,
    label: 'CT nước ngoài (CT2)',
  },
  wfh: {
    group: 'work', category: 'wfh', symbol: 'WFH', rev: 2,
    label: 'Work from home (WFH)',
  },
  compensatory_leave: {
    group: 'work', category: 'paid_leave', symbol: 'NB', rev: 2,
    label: 'Đổi ca/Nghỉ bù (NB)',
  },
  late: {
    group: 'attendance', category: 'explanation', symbol: null, rev: 2,
    label: 'GT · Đi muộn',
  },
  early_leave: {
    group: 'attendance', category: 'explanation', symbol: null, rev: 2,
    label: 'GT · Về sớm',
  },
  forgot_checkout: {
    group: 'attendance', category: 'explanation', symbol: null, rev: 2,
    label: 'GT · Bổ sung giờ ra',
  },
  overtime: {
    group: 'attendance', category: 'overtime', symbol: null, rev: 2,
    label: 'Đăng ký tăng ca (OT)',
  },
  night_shift: {
    group: 'attendance', category: 'night_shift', symbol: null, rev: 2,
    label: 'Đăng ký ca đêm (Đ)',
  },
  vehicle_update: {
    group: 'other', category: 'admin', symbol: null, rev: 2,
    label: 'Đổi thông tin gửi xe',
  },
  other: {
    group: 'other', category: 'other', symbol: 'K', rev: 2,
    label: 'Khác (K)',
  },
};

const REQUEST_TYPE_KEYS = Object.keys(REQUEST_TYPES);

// Nhóm nghỉ có hưởng lương (tính 1.0 công, không trừ lương)
const PAID_LEAVE_TYPES = REQUEST_TYPE_KEYS.filter(k => REQUEST_TYPES[k].category === 'paid_leave');

// Chỉ 2 loại này trừ quỹ phép/n ngày phép (LeaveBalance) — theo Quy chế Đ.7, Đ.9
const BALANCE_DEDUCTING_TYPES = ['annual_leave', 'sick_leave'];

// Các loại nghỉ tạo bản ghi Attendance khi duyệt (bỏ qua CN/ngày lễ như logic hiện hành)
const LEAVE_RECORD_TYPES = ['annual_leave', 'sick_leave', 'unpaid_leave', 'special_leave', 'maternity_leave', 'compensatory_leave'];

// Giải trình công: 3 type riêng ở DB, gộp 1 thẻ trên UI
const EXPLANATION_TYPES = ['late', 'early_leave', 'forgot_checkout'];

const isRequestType = type => Object.prototype.hasOwnProperty.call(REQUEST_TYPES, type);

const getRequestType = type => (isRequestType(type) ? REQUEST_TYPES[type] : null);

const getRequestLabel = type => getRequestType(type)?.label || type;

// Số ngày làm việc T2–T7 trong khoảng (YYYY-MM-DD), để xét định mức nghỉ riêng
const countWorkingDays = (startDateStr, endDateStr) => {
  if (!startDateStr) return 0;
  const endStr = endDateStr || startDateStr;
  const start = new Date(startDateStr + 'T00:00:00+07:00');
  const end = new Date(endStr + 'T00:00:00+07:00');
  if (isNaN(start.getTime()) || isNaN(end.getTime()) || end < start) return 1;
  let count = 0;
  const current = new Date(start);
  while (current <= end) {
    const day = current.getDay(); // 0 = Chủ Nhật
    if (day !== 0) count += 1;
    current.setDate(current.getDate() + 1);
  }
  return count;
};

module.exports = {
  REQUEST_TYPE_GROUPS,
  REQUEST_TYPES,
  REQUEST_TYPE_KEYS,
  PAID_LEAVE_TYPES,
  BALANCE_DEDUCTING_TYPES,
  LEAVE_RECORD_TYPES,
  EXPLANATION_TYPES,
  isRequestType,
  getRequestType,
  getRequestLabel,
  countWorkingDays,
};