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

// Lõi giao khoảng duy nhất (ms): tổng phần giao của [startMs, endMs] với các cửa sổ.
// Mọi engine (net hours, worked units, payroll T1-T5) đều quy về đây.
const workedMsInWindows = (startMs, endMs, windowsMs) => {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return 0;
  let total = 0;
  (windowsMs || []).forEach(([from, to]) => {
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return;
    const lo = Math.max(startMs, from);
    const hi = Math.min(endMs, to);
    if (hi > lo) total += hi - lo;
  });
  return total;
};

// Số phút giao nhau giữa [check-in, check-out] và khung nghỉ trưa của ngày check-in
const calculateLunchOverlapMinutes = (checkInDate, checkOutDate, lunchStart = DEFAULT_LUNCH_BREAK.start, lunchEnd = DEFAULT_LUNCH_BREAK.end) => {
  const checkIn = new Date(checkInDate);
  const checkOut = new Date(checkOutDate);
  if (Number.isNaN(checkIn.getTime()) || Number.isNaN(checkOut.getTime()) || checkOut <= checkIn) return 0;

  const start = buildVnThreshold(checkIn, lunchStart, DEFAULT_LUNCH_BREAK.start);
  const end = buildVnThreshold(checkIn, lunchEnd, DEFAULT_LUNCH_BREAK.end);
  if (!start || !end || end <= start) return 0;

  return Math.round(workedMsInWindows(checkIn.getTime(), checkOut.getTime(), [[start.getTime(), end.getTime()]]) / (1000 * 60));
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

  const workedMs = workedMsInWindows(checkIn.getTime(), checkOut.getTime(), [
    [morningStart.getTime(), morningEnd.getTime()],
    [afternoonStart.getTime(), afternoonEnd.getTime()],
  ]);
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

// Admin đã ghi đè ký hiệu công thủ công (notes chứa [X] / [0,875X] / [1,5X]...) thì mọi luồng
// tự động (check-in, check-out, override giờ) KHÔNG được ghi đè work_units đã chốt.
const EXPLICIT_SYMBOL_MARKERS = ['[X]', '[0,5X]', '[1,5X]', '[1.5X]', '[1,75X]', '[1.75X]', '[2X]', '[2.0X]', '[3X]', '[3.0X]'];
const hasExplicitSymbolOverride = (notes) => {
  const upper = String(notes || '').toUpperCase();
  if (EXPLICIT_SYMBOL_MARKERS.some(marker => upper.includes(marker))) return true;
  // Ký hiệu công trừ động: [0,875X] / [0.875X] / [0,75X]...
  return /\[0[.,]\d+X\]/.test(upper);
};

// Phân loại mức đi muộn theo quy định công ty chuẩn múi giờ +07:00 (Ca 09:00 - 18:30)
// [21/10/2026] Đi muộn KHÔNG trừ công ngay: chỉ ghi nhận nhãn + số phút muộn (tạm tính 1.0 công).
// Công thực tế được chốt khi check-out theo GIỜ LÀM THỰC TẾ (calculateWorkedWorkUnits):
// "muộn mà tăng ca đủ giờ thì không bị trừ, chỉ làm không đủ 8 tiếng mới trừ".
function calculateLateTier(checkInDate, workStartStr = '09:00', minorMins = 30, mediumMins = 60) {
  if (!checkInDate) {
    return {
      is_late: false,
      late_minutes: 0,
      late_tier: 'on_time',
      label: 'Chưa check-in',
      work_units: 0,
      credit_symbol: ''
    };
  }

  const checkIn = new Date(checkInDate);
  if (isNaN(checkIn.getTime())) {
    return {
      is_late: false,
      late_minutes: 0,
      late_tier: 'on_time',
      label: 'Thời gian không hợp lệ',
      work_units: 0,
      credit_symbol: ''
    };
  }

  const dateStr = checkIn.toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });
  const timePart = (workStartStr && typeof workStartStr === 'string' && workStartStr.includes(':')) ? workStartStr.trim() : '09:00';
  const [startH, startM] = timePart.split(':').map(s => String(s).padStart(2, '0'));

  // Mốc bắt đầu ca làm việc chuẩn theo múi giờ Việt Nam +07:00
  const targetDate = new Date(`${dateStr}T${startH}:${startM}:00+07:00`);

  const diffMs = checkIn.getTime() - targetDate.getTime();
  const diffMins = Math.floor(diffMs / (1000 * 60));

  // Mốc cutoff giảm công ĐỘC LẬP cố định 09:30:00 (chuẩn múi giờ VN +07:00)
  const cutoff0930Ms = new Date(`${dateStr}T09:30:00+07:00`).getTime();

  // Tier cảnh báo muộn nhẹ / muộn vừa (phục vụ hiển thị nhãn)
  const minorMinutesNum = Number(minorMins ?? 30);
  const mediumMinutesNum = Number(mediumMins ?? 60);

  if (diffMs <= 0) {
    return {
      is_late: false,
      late_minutes: 0,
      late_tier: 'on_time',
      label: `Đúng giờ (≤ ${timePart})`,
      work_units: 1.0,
      credit_symbol: 'x'
    };
  } else if (checkIn.getTime() <= cutoff0930Ms) {
    return {
      is_late: true,
      late_minutes: diffMins,
      late_tier: diffMins <= minorMinutesNum ? 'late_minor' : 'late_medium',
      label: `Muộn nhẹ (+${diffMins}p)`,
      work_units: 1.0,
      credit_symbol: 'x'
    };
  } else {
    return {
      is_late: true,
      late_minutes: diffMins,
      late_tier: diffMins <= mediumMinutesNum ? 'late_medium' : 'late_severe',
      label: `Muộn (+${diffMins}p)`,
      work_units: 1.0,
      credit_symbol: 'x'
    };
  }
}

// Mọi trường suy diễn của Attendance tính MỘT chỗ (checkout là nguồn semantics):
// total/OT/early/overnight từ calculateAttendanceMetrics; work_units theo nhánh
// ngày lễ (mint multiplier) / loại miễn trừ (wfh/site/client) / ghi đè thủ công;
// OT xuyên ngày chờ duyệt, OT cùng ngày tự duyệt. workUnits=null nghĩa là giữ nguyên
// giá trị cũ. `settings` là SystemSetting (hoặc shift_snapshot có cùng shape).
// Trả kèm `snapshot` để lưu vào Attendance.shift_snapshot lúc chốt ca (OP-13).
const calculateDerivedAttendance = ({
  checkInTime, checkOutTime, checkInType, notes, settings,
  holidayMultiplier, isHoliday = false,
} = {}) => {
  const workStartTime = settings?.work_start_time || DEFAULT_SHIFT_WINDOWS.workStart;
  const workEndTime = settings?.work_end_time || '18:30';
  const otStartTime = settings?.ot_start_time || '18:30';
  const lunchStart = settings?.lunch_break_start || DEFAULT_SHIFT_WINDOWS.lunchStart;
  const lunchEnd = settings?.lunch_break_end || DEFAULT_SHIFT_WINDOWS.lunchEnd;
  const workHoursPerDay = Number(settings?.work_hours_per_day) || 8;

  const hasOut = Boolean(checkOutTime) && !Number.isNaN(new Date(checkOutTime).getTime());
  const metrics = hasOut
    ? calculateAttendanceMetrics(checkInTime, checkOutTime, { workEndTime, otStartTime, lunchStart, lunchEnd })
    : { totalHours: 0, otHours: 0, isEarlyLeave: false, earlyMinutes: 0, isOvernight: false };

  let workUnits = null;
  if (isHoliday) {
    if (!hasExplicitSymbolOverride(notes)) workUnits = normalizeHolidayMultiplier(holidayMultiplier);
  } else if (!['wfh', 'site', 'client'].includes(checkInType) && !hasExplicitSymbolOverride(notes)) {
    workUnits = calculateWorkedWorkUnits(checkInTime, checkOutTime, {
      standardMinutes: workHoursPerDay * 60,
      workStart: workStartTime,
      lunchStart,
      lunchEnd,
      workEnd: settings?.work_end_time || DEFAULT_SHIFT_WINDOWS.workEnd,
    }).workUnits;
  }

  let otFields;
  if (metrics.isOvernight) {
    otFields = metrics.otHours > 0
      ? { ot_hours: 0, ot_hours_proposed: metrics.otHours, ot_status: 'pending_approval' }
      : { ot_hours: 0, ot_hours_proposed: 0, ot_status: 'none' };
  } else {
    otFields = {
      ot_hours: metrics.otHours,
      ot_hours_proposed: metrics.otHours,
      ot_status: metrics.otHours > 0 ? 'auto_approved' : 'none',
    };
  }

  return {
    totalHours: Math.max(0, metrics.totalHours || 0),
    otHours: metrics.otHours,
    isEarlyLeave: metrics.isEarlyLeave,
    earlyMinutes: metrics.earlyMinutes,
    isOvernight: metrics.isOvernight,
    workUnits,
    ...otFields,
    snapshot: {
      work_start_time: workStartTime,
      work_end_time: workEndTime,
      ot_start_time: otStartTime,
      work_hours_per_day: workHoursPerDay,
      lunch_break_start: lunchStart,
      lunch_break_end: lunchEnd,
    },
  };
};

module.exports = {
  VN_TIME_ZONE,
  getVnDateString,
  isOvernightShift,
  normalizeClockTime,
  buildVnThreshold,
  workedMsInWindows,
  calculateRawTotalHours,
  calculateLunchOverlapMinutes,
  calculateNetTotalHours,
  DEFAULT_LUNCH_BREAK,
  calculateOT,
  calculateAttendanceMetrics,
  calculateWorkedWorkUnits,
  DEFAULT_SHIFT_WINDOWS,
  formatWorkUnitSymbol,
  formatDurationHoursMinutes,
  normalizeHolidayMultiplier,
  hasExplicitSymbolOverride,
  calculateLateTier,
  calculateDerivedAttendance,
};
