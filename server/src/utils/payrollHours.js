// utils/payrollHours.js — Toán giờ công thuần (không I/O) cho Bảng chốt công T1–T5
// Nguồn quy chế: ET-HR-2027 Đ.5 (ca chuẩn), Đ.6 (thiếu một lượt → 04 giờ), Đ.12 (OT 19:00–21:00),
// Đ.13 (ban đêm 22:00–06:00). Mọi giờ làm tròn 0,25h theo brief §4B.

const { SYMBOL_DAY_KIND } = require('./timesheetSymbol');
const { workedMsInWindows } = require('./attendanceCalculations');

const VN_OFFSET_MS = 7 * 60 * 60 * 1000; // Asia/Ho_Chi_Minh (UTC+7, không DST)
const DAY_MINUTES = 1440;
const QUARTER_HOUR = 0.25;

// Mặc định quy chế khi SystemSetting thiếu/không hợp lệ
const REGULATION_WINDOWS = Object.freeze({
  work_start: '09:00',
  work_end: '18:30',
  lunch_start: '12:30',
  lunch_end: '14:00',
});

// Hằng số quy chế (không lấy từ SystemSetting)
const OT_WINDOW = Object.freeze(['19:00', '21:00']);
const NIGHT_WINDOW = Object.freeze(['22:00', '06:00']);

const CLOCK_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

const pad2 = value => String(value).padStart(2, '0');

const parseClock = (value, fallback = null) => {
  const candidate = typeof value === 'string' ? value.trim() : '';
  if (!CLOCK_PATTERN.test(candidate)) return fallback;
  const [hours, minutes] = candidate.split(':').map(Number);
  return hours * 60 + minutes;
};

const formatClock = (minutes, fallback = null) => {
  const parsed = Number(minutes);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > DAY_MINUTES) return fallback;
  return `${pad2(Math.floor(parsed / 60))}:${pad2(parsed % 60)}`;
};

// Làm tròn 0,25h (mọi sai số phút đều quy về bước 15 phút)
const roundQuarter = (hours) => {
  const parsed = Number(hours);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.round(parsed / QUARTER_HOUR) * QUARTER_HOUR;
};

// Cửa sổ ca làm việc: chỉ nhận từ SystemSetting khi ĐỦ 4 mốc hợp lệ và đúng thứ tự
const resolveWindows = (settings) => {
  const candidate = {
    work_start: parseClock(settings?.work_start_time),
    work_end: parseClock(settings?.work_end_time),
    lunch_start: parseClock(settings?.lunch_break_start),
    lunch_end: parseClock(settings?.lunch_break_end),
  };
  const values = Object.values(candidate);
  const isValid = values.every(value => Number.isFinite(value))
    && candidate.work_start < candidate.lunch_start
    && candidate.lunch_start < candidate.lunch_end
    && candidate.lunch_end < candidate.work_end;

  if (!isValid) {
    return {
      work_start: REGULATION_WINDOWS.work_start,
      work_end: REGULATION_WINDOWS.work_end,
      lunch_start: REGULATION_WINDOWS.lunch_start,
      lunch_end: REGULATION_WINDOWS.lunch_end,
      ot: [...OT_WINDOW],
      night: [...NIGHT_WINDOW],
      from_settings: false,
    };
  }

  return {
    work_start: formatClock(candidate.work_start, REGULATION_WINDOWS.work_start),
    work_end: formatClock(candidate.work_end, REGULATION_WINDOWS.work_end),
    lunch_start: formatClock(candidate.lunch_start, REGULATION_WINDOWS.lunch_start),
    lunch_end: formatClock(candidate.lunch_end, REGULATION_WINDOWS.lunch_end),
    ot: [...OT_WINDOW],
    night: [...NIGHT_WINDOW],
    from_settings: true,
  };
};

// Ngày (YYYY-MM-DD) và số phút trong ngày theo múi giờ Việt Nam
const toVnDayKey = (value) => {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Date(date.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
};

const toVnMinutes = (value) => {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const shifted = new Date(date.getTime() + VN_OFFSET_MS);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
};

// Khoảng làm việc quy về phút TỪ 00:00 của ngày `dateStr`:
// - check-out sang ngày sau → end > 1440 (phần sau 00:00 của ngày check-in)
// - check-out cùng ngày nhưng nhỏ hơn start (ca qua đêm ghi ở ngày check-in) → start = 0
const buildWorkInterval = (attendance, dateStr) => {
  const checkIn = attendance?.check_in_time ? new Date(attendance.check_in_time) : null;
  const checkOut = attendance?.check_out_time ? new Date(attendance.check_out_time) : null;
  const hasIn = Boolean(checkIn && !Number.isNaN(checkIn.getTime()));
  const hasOut = Boolean(checkOut && !Number.isNaN(checkOut.getTime()));

  let start = hasIn ? toVnMinutes(checkIn) : null;
  let end = hasOut ? toVnMinutes(checkOut) : null;

  if (hasOut) {
    const outDay = toVnDayKey(checkOut);
    if (outDay && outDay > dateStr) end += DAY_MINUTES;
    else if (outDay && outDay <= dateStr && end !== null && end < start) {
      // Ca xuyên đêm ghi ở ngày check-in: ngày sau chỉ nhận phần sau 00:00
      start = 0;
      end = toVnMinutes(checkOut);
    }
  }

  if (start !== null && end !== null && end <= start) end = null;

  return { start, end, hasIn, hasOut, hasWork: hasIn || hasOut };
};

// Giao của [start,end) với [windowStart,windowEnd). Khoảng làm việc được cắt về
// [0, 1440) để phần trước 00:00 (thuộc ngày hôm trước) không bị tính hai lần.
// Ủy quyền lõi ms duy nhất (workedMsInWindows) sau khi cắt [0,1440] như cũ.
const overlapMinutes = (interval, windowStart, windowEnd) => {
  if (!interval || interval.start === null || interval.end === null) return 0;
  return workedMsInWindows(
    Math.max(interval.start, 0) * 60000,
    Math.min(interval.end, DAY_MINUTES) * 60000,
    [[windowStart * 60000, windowEnd * 60000]],
  ) / 60000;
};

// Ca sáng [work_start, lunch_start], ca chiều [lunch_end, work_end]
const splitWorkWindows = (windows) => {
  const win = windows?.work_start ? windows : resolveWindows(null);
  const morningStart = parseClock(win.work_start, parseClock(REGULATION_WINDOWS.work_start));
  const workEnd = parseClock(win.work_end, parseClock(REGULATION_WINDOWS.work_end));
  const lunchStart = parseClock(win.lunch_start, parseClock(REGULATION_WINDOWS.lunch_start));
  const lunchEnd = parseClock(win.lunch_end, parseClock(REGULATION_WINDOWS.lunch_end));
  return { morningStart, workEnd, lunchStart, lunchEnd };
};

const toHours = minutes => roundQuarter(minutes / 60);

/**
 * Gợi ý giờ T1–T5 cho một ngày.
 * @param {object} params
 * @param {string} params.symbol      Ký hiệu Bảng công (x, CT1, WFH, P, L, ...)
 * @param {object} [params.att]       Bản ghi Attendance của ngày (đã lean)
 * @param {string} params.date        YYYY-MM-DD (ngày check-in)
 * @param {number} params.weekday     0 = Chủ Nhật
 * @param {boolean} params.isHoliday
 * @param {object} params.windows     Kết quả resolveWindows()
 */
const suggestDayHours = ({ symbol, att, date, weekday, isHoliday = false, windows }) => {
  // att có thể là lean object lồng user_id đã populate -> dùng đúng các trường giờ cần thiết
  const attDoc = att && (att.check_in_time || att.check_out_time) ? att : null;
  const win = windows?.work_start ? windows : resolveWindows(null);
  const dayKind = SYMBOL_DAY_KIND[symbol] || null;
  const interval = buildWorkInterval(attDoc, date);
  const { hasIn, hasOut, hasWork } = interval;
  // Ca xuyên đêm ghi ở ngày check-in: ngày sau không có giờ vào/ra của chính mình
  const hasOwnDayWork = hasWork && hasIn
    && toVnDayKey(attDoc.check_in_time) === date;

  const { morningStart, workEnd, lunchStart, lunchEnd } = splitWorkWindows(win);
  const otStart = parseClock(win.ot?.[0], parseClock(OT_WINDOW[0]));
  const otEnd = parseClock(win.ot?.[1], parseClock(OT_WINDOW[1]));
  const nightStart = parseClock(win.night?.[0], parseClock(NIGHT_WINDOW[0]));
  const nightEnd = parseClock(win.night?.[1], parseClock(NIGHT_WINDOW[1]));

  // Khung đêm: [22:00 hôm nay, 06:00 mai] và [22:00 hôm qua, 06:00 hôm nay]
  const nightToday = [nightStart, nightEnd > nightStart ? nightEnd : nightEnd + DAY_MINUTES];
  const nightYesterday = [nightToday[0] - DAY_MINUTES, nightToday[1] - DAY_MINUTES];
  const nightMinutes = overlapMinutes(interval, nightToday[0], nightToday[1])
    + overlapMinutes(interval, nightYesterday[0], nightYesterday[1]);

  // Thiếu bản ghi, hoặc chỉ có giờ của ca hôm trước (att của ngày khác) = không có dữ liệu của ngày này
  const flags = [];
  if (!hasOwnDayWork) flags.push('NO_DATA');
  else if (hasIn !== hasOut) flags.push('MISSING_PUNCH');

  // Admin nhập số giờ làm thực tế (không chấm công): dùng đúng số giờ, không làm tròn 0,25
  const manualHoursRaw = att ? Number(att.manual_hours) : NaN;
  const manualHours = Number.isFinite(manualHoursRaw) && manualHoursRaw > 0
    ? Math.round(manualHoursRaw * 100) / 100
    : null;
  if (manualHours !== null) {
    const idx = flags.indexOf('NO_DATA');
    if (idx !== -1) flags.splice(idx, 1);
  }

  const base = { t1: 0, t2: 0, t3: 0, t4: 0, t5: 0, wfh_credit: 0 };

  // 1) WFH — không tính OT/ca đêm, mặc định 0,5 công (Admin nâng lên 1,0 khi bất khả kháng)
  if (dayKind === 'wfh') {
    return { ...base, wfh_credit: 0.5, kind: 'wfh', flags };
  }

  // 2) Ngày được bao phủ toàn ngày (CT1, CT2, P, O, KL, VR, TS, NB, K)
  if (dayKind) {
    return { ...base, kind: dayKind, flags };
  }

  // 3) Ngày lễ: Admin nhập tay -> T5 = đúng số giờ (không chặn 8h), kể cả không chấm công
  if (isHoliday && manualHours !== null) {
    return { ...base, t5: manualHours, kind: 'holiday_worked', flags };
  }

  // 4) Ngày lễ không đi làm → hưởng 1 công (chỉ tính T2–T7, CN không thuộc ngày công chuẩn)
  if (isHoliday && !hasWork) {
    return { ...base, kind: 'holiday_off', flags };
  }

  // 5) Ngày lễ có đi làm → T5 = giờ thực tế trong [work_start, 22:00] trừ nghỉ trưa và giờ đêm
  if (isHoliday && hasWork) {
    const dayMinutes = overlapMinutes(interval, morningStart, nightToday[0])
      - overlapMinutes(interval, lunchStart, lunchEnd);
    return { ...base, t5: toHours(Math.max(0, dayMinutes)), kind: 'holiday_worked', flags };
  }

  // 6) Chủ Nhật: Admin nhập tay -> T3 = đúng số giờ, T4 = 0
  if (weekday === 0 && manualHours !== null) {
    return { ...base, t3: manualHours, t4: 0, kind: 'sunday_worked', flags };
  }

  // 7) Chủ Nhật có đi làm → T3 (hệ số 200%) + T4 giờ đêm
  if (weekday === 0) {
    const dayMinutes = overlapMinutes(interval, morningStart, nightToday[0])
      - overlapMinutes(interval, lunchStart, lunchEnd);
    return {
      ...base,
      t3: toHours(Math.max(0, dayMinutes)),
      t4: toHours(nightMinutes),
      kind: hasWork ? 'sunday_worked' : 'sunday',
      flags,
    };
  }

  // 8) Ngày làm việc thường (T2–T7)
  let t1 = 0;
  if (manualHours !== null) {
    t1 = Math.min(8, manualHours);
  } else if (hasIn && hasOut) {
    const standardMinutes = overlapMinutes(interval, morningStart, lunchStart)
      + overlapMinutes(interval, lunchEnd, workEnd);
    t1 = toHours(Math.min(8 * 60, standardMinutes));
  } else if (hasIn || hasOut) {
    t1 = 4; // Đ.6: thiếu MỘT lượt → tạm ghi nhận 04 giờ công
  }

  return {
    t1,
    t2: toHours(Math.min(2 * 60, overlapMinutes(interval, otStart, otEnd))),
    t3: 0,
    t4: toHours(Math.min(8 * 60, nightMinutes)),
    t5: 0,
    wfh_credit: 0,
    kind: hasOwnDayWork ? 'normal' : 'no_data',
    flags,
  };
};

module.exports = {
  VN_OFFSET_MS,
  DAY_MINUTES,
  QUARTER_HOUR,
  REGULATION_WINDOWS,
  OT_WINDOW,
  NIGHT_WINDOW,
  pad2,
  parseClock,
  formatClock,
  roundQuarter,
  resolveWindows,
  toVnDayKey,
  toVnMinutes,
  buildWorkInterval,
  overlapMinutes,
  splitWorkWindows,
  suggestDayHours,
};
