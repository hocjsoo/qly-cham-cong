const VN_TIME_ZONE = 'Asia/Ho_Chi_Minh';
const VN_OFFSET = '+07:00';

const getVnDateString = (date) => {
  const parsedDate = new Date(date);
  if (Number.isNaN(parsedDate.getTime())) return '';
  return parsedDate.toLocaleDateString('en-CA', { timeZone: VN_TIME_ZONE });
};

const isOvernightShift = (checkInDate, checkOutDate) => {
  const inStr = getVnDateString(checkInDate);
  const outStr = getVnDateString(checkOutDate);
  if (!inStr || !outStr) return false;
  return inStr !== outStr;
};

const normalizeClockTime = (value, fallback = '18:30') => {
  const candidate = typeof value === 'string' ? value.trim() : '';
  if (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(candidate)) return candidate;
  return fallback;
};

const buildVnThreshold = (date, clockTime, fallback = '18:30') => {
  const parsedDate = new Date(date);
  if (Number.isNaN(parsedDate.getTime())) return null;

  const dateStr = parsedDate.toLocaleDateString('en-CA', { timeZone: VN_TIME_ZONE });
  const normalizedTime = normalizeClockTime(clockTime, fallback);
  return new Date(`${dateStr}T${normalizedTime}:00${VN_OFFSET}`);
};

// Giờ nghỉ trưa mặc định theo Quy chế ET-HR-2027 Đ.5 (khách chốt 11/12/2026):
// "Mặc định trừ hộ a 1,5h nghỉ trưa (12h30-14h)" — trừ khỏi TỔNG GIỜ LÀM VIỆC hiển thị.
// Giờ tối ở lại vẫn để giờ thực, Admin xác nhận sau (không tự trừ, không tự duyệt).
const DEFAULT_LUNCH_BREAK = Object.freeze({ start: '12:30', end: '14:00' });

// Số phút giao nhau giữa [check-in, check-out] và khung nghỉ trưa của ngày check-in
const calculateLunchOverlapMinutes = (checkInDate, checkOutDate, lunchStart = DEFAULT_LUNCH_BREAK.start, lunchEnd = DEFAULT_LUNCH_BREAK.end) => {
  const checkIn = new Date(checkInDate);
  const checkOut = new Date(checkOutDate);
  if (Number.isNaN(checkIn.getTime()) || Number.isNaN(checkOut.getTime()) || checkOut <= checkIn) return 0;

  const start = buildVnThreshold(checkIn, lunchStart, DEFAULT_LUNCH_BREAK.start);
  const end = buildVnThreshold(checkIn, lunchEnd, DEFAULT_LUNCH_BREAK.end);
  if (!start || !end || end <= start) return 0;

  const from = Math.max(checkIn.getTime(), start.getTime());
  const to = Math.min(checkOut.getTime(), end.getTime());
  return to > from ? Math.round((to - from) / (1000 * 60)) : 0;
};

// Tổng giờ làm việc = (ra − vào) − giờ nghỉ trưa thực tế nằm trong ca
const calculateNetTotalHours = (checkInDate, checkOutDate, options = {}) => {
  const { precision = 1, lunchStart = DEFAULT_LUNCH_BREAK.start, lunchEnd = DEFAULT_LUNCH_BREAK.end, deductLunch = true } = options;
  const rawHours = calculateRawTotalHours(checkInDate, checkOutDate, null);
  if (!deductLunch) return Number(rawHours.toFixed(precision));

  const lunchMinutes = calculateLunchOverlapMinutes(checkInDate, checkOutDate, lunchStart, lunchEnd);
  const netHours = Math.max(0, rawHours - lunchMinutes / 60);
  return Number(netHours.toFixed(precision));
};

const calculateRawTotalHours = (checkInDate, checkOutDate, precision = null) => {
  const checkIn = new Date(checkInDate);
  const checkOut = new Date(checkOutDate);
  if (Number.isNaN(checkIn.getTime()) || Number.isNaN(checkOut.getTime()) || checkOut <= checkIn) return 0;

  const diffHours = (checkOut.getTime() - checkIn.getTime()) / (1000 * 60 * 60);
  if (precision !== null && Number.isInteger(precision) && precision >= 0 && precision <= 3) {
    return Number(diffHours.toFixed(precision));
  }
  return Number(diffHours.toFixed(2));
};

// Mốc OT tính theo ngày bắt đầu ca (checkInDate), không tính theo ngày của checkOutDate.
// Tự động giữ độ chính xác theo từng phút (ví dụ 6.05h = 6 giờ 03 phút).
const calculateOT = (checkInDate, checkOutDate, otStartTime = '18:30', precision = null) => {
  const checkIn = new Date(checkInDate);
  const checkOut = new Date(checkOutDate);
  if (Number.isNaN(checkIn.getTime()) || Number.isNaN(checkOut.getTime()) || checkOut <= checkIn) return 0;

  const otThreshold = buildVnThreshold(checkIn, otStartTime, '18:30');
  if (!otThreshold || checkOut <= otThreshold) return 0;

  const otStartMs = Math.max(checkIn.getTime(), otThreshold.getTime());
  const diffHours = (checkOut.getTime() - otStartMs) / (1000 * 60 * 60);
  if (precision !== null && Number.isInteger(precision) && precision >= 0 && precision <= 3) {
    return Math.max(0, Number(diffHours.toFixed(precision)));
  }
  return Math.max(0, Number(diffHours.toFixed(2)));
};

const calculateAttendanceMetrics = (
  checkInDate,
  checkOutDate,
  { workEndTime = '18:30', otStartTime = '18:30', totalPrecision = 1, lunchStart = DEFAULT_LUNCH_BREAK.start, lunchEnd = DEFAULT_LUNCH_BREAK.end, deductLunch = true } = {}
) => {
  const checkIn = new Date(checkInDate);
  const checkOut = new Date(checkOutDate);
  const isOvernight = isOvernightShift(checkIn, checkOut);
  const workEndThreshold = buildVnThreshold(checkIn, workEndTime, '18:30');
  const isValidCheckOut = !Number.isNaN(checkOut.getTime());
  const isEarlyLeave = Boolean(!isOvernight && isValidCheckOut && workEndThreshold && checkOut < workEndThreshold);

  return {
    // Tổng giờ làm = (ra − vào) − nghỉ trưa thực tế trong ca (mặc định 12:30–14:00)
    totalHours: calculateNetTotalHours(checkIn, checkOut, { precision: totalPrecision, lunchStart, lunchEnd, deductLunch }),
    otHours: calculateOT(checkIn, checkOut, otStartTime),
    isEarlyLeave,
    earlyMinutes: isEarlyLeave
      ? Math.max(0, Math.ceil((workEndThreshold.getTime() - checkOut.getTime()) / (1000 * 60)))
      : 0,
    isOvernight,
  };
};

// Ký hiệu bảng công động: 1 -> 'x'; 0.875 -> '0,875x'; 0.75 -> '0,75x' (giữ tương thích legacy); 0 -> 'KL'
const formatWorkUnitSymbol = (workUnits) => {
  const u = Number(workUnits);
  if (!Number.isFinite(u)) return '';
  if (u >= 1) return 'x';
  if (u <= 0) return 'KL';
  return `${u.toFixed(4).replace(/0+$/, '').replace(/\.$/, '').replace('.', ',')}x`;
};

// Công theo GIỜ TRONG KHUNG CA (khách chốt 07/12/2026):
// "Đi muộn dù có ở lại bù đủ giờ KHÔNG tự động thành 1,0" + "giờ công chuẩn tối đa vẫn là 8 tiếng".
// Công = phần giao nhau của [check-in, check-out] với ca sáng + ca chiều, KHÔNG tính nghỉ trưa.
// Giờ ngoài khung ca (OT tối, làm đêm, Chủ nhật, lễ) là cột riêng — không bù vào công hành chính.
const DEFAULT_SHIFT_WINDOWS = Object.freeze({
  workStart: '09:00',
  lunchStart: '12:30',
  lunchEnd: '14:00',
  workEnd: '18:30',
});

// Đổi "HH:mm" thành số phút tính từ 00:00 (fallback khi chuỗi không hợp lệ)
const clockToMinutes = (value, fallback = 0) => {
  const candidate = typeof value === 'string' ? value.trim() : '';
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(candidate);
  if (!match) return fallback;
  return Number(match[1]) * 60 + Number(match[2]);
};

const calculateWorkedWorkUnits = (checkInDate, checkOutDate, options = {}) => {
  const {
    standardMinutes = 480,
    workStart = DEFAULT_SHIFT_WINDOWS.workStart,
    lunchStart = DEFAULT_SHIFT_WINDOWS.lunchStart,
    lunchEnd = DEFAULT_SHIFT_WINDOWS.lunchEnd,
    workEnd = DEFAULT_SHIFT_WINDOWS.workEnd,
  } = options;

  const std = Number(standardMinutes) > 0 ? Number(standardMinutes) : 480;
  const checkIn = new Date(checkInDate);
  const checkOut = new Date(checkOutDate);

  if (Number.isNaN(checkIn.getTime()) || Number.isNaN(checkOut.getTime()) || checkOut <= checkIn) {
    return { workedMinutes: 0, missingMinutes: std, workUnits: 0 };
  }

  // Mốc ca tính theo NGÀY CHECK-IN (giờ Việt Nam)
  const morningStart = buildVnThreshold(checkIn, workStart, DEFAULT_SHIFT_WINDOWS.workStart);
  const morningEnd = buildVnThreshold(checkIn, lunchStart, DEFAULT_SHIFT_WINDOWS.lunchStart);
  const afternoonStart = buildVnThreshold(checkIn, lunchEnd, DEFAULT_SHIFT_WINDOWS.lunchEnd);
  const afternoonEnd = buildVnThreshold(checkIn, workEnd, DEFAULT_SHIFT_WINDOWS.workEnd);

  if (!morningStart || !morningEnd || !afternoonStart || !afternoonEnd) {
    return { workedMinutes: 0, missingMinutes: std, workUnits: 0 };
  }

  const overlapMs = (from, to) => {
    const start = Math.max(checkIn.getTime(), from.getTime());
    const end = Math.min(checkOut.getTime(), to.getTime());
    return end > start ? end - start : 0;
  };

  const workedMs = overlapMs(morningStart, morningEnd) + overlapMs(afternoonStart, afternoonEnd);
  const workedMinutes = Math.min(std, Math.round(workedMs / (1000 * 60)));
  const missingMinutes = Math.max(0, std - workedMinutes);
  const workUnits = Math.max(0, Math.round((1 - missingMinutes / std) * 10000) / 10000);

  return { workedMinutes, missingMinutes, workUnits };
};

const formatDurationHoursMinutes = (hours) => {
  const numHours = Number(hours);
  if (!Number.isFinite(numHours) || numHours <= 0) return '0 giờ 00 phút';
  const totalMinutes = Math.round(numHours * 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h > 0 && m > 0) return `${h} giờ ${String(m).padStart(2, '0')} phút`;
  if (h > 0) return `${h} giờ 00 phút`;
  return `${m} phút`;
};

const normalizeHolidayMultiplier = (value, fallback = 1.5) => {
  const numericValue = Number(value);
  return [1.5, 1.75, 2, 3].includes(numericValue) ? numericValue : fallback;
};

module.exports = {
  VN_TIME_ZONE,
  getVnDateString,
  isOvernightShift,
  normalizeClockTime,
  buildVnThreshold,
  calculateRawTotalHours,
  calculateLunchOverlapMinutes,
  calculateNetTotalHours,
  DEFAULT_LUNCH_BREAK,
  calculateOT,
  calculateAttendanceMetrics,
  calculateWorkedWorkUnits,
  DEFAULT_SHIFT_WINDOWS,
  clockToMinutes,
  formatWorkUnitSymbol,
  formatDurationHoursMinutes,
  normalizeHolidayMultiplier,
};
