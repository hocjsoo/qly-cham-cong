// services/payrollTimesheetService.js — Dựng dữ liệu Bảng chốt công tháng T1–T5
// Nguồn: Attendance (khách quan) + PayrollTimesheetEntry (Admin xác nhận) + SystemSetting + Holiday + TimesheetLock.

const User = require('../models/User');
const Attendance = require('../models/Attendance');
const Holiday = require('../models/Holiday');
const SystemSetting = require('../models/SystemSetting');
const TimesheetLock = require('../models/TimesheetLock');
const PayrollTimesheetEntry = require('../models/PayrollTimesheetEntry');
const { getActiveEmploymentFilter, isInactiveEmploymentStatus } = require('../utils/employmentStatus');
const {
  resolveStructuredTimesheetSymbol,
  resolveLegacyNotesSymbol,
  resolveTimesheetSymbol,
  SYMBOL_DAY_KIND,
} = require('../utils/timesheetSymbol');
const {
  resolveWindows,
  suggestDayHours,
  parseClock,
  roundQuarter,
  REGULATION_WINDOWS,
} = require('../utils/payrollHours');

const DEFAULT_HOLIDAY_MULTIPLIER = 1.5;
const HOUR_FIELDS = ['t1', 't2', 't3', 't4', 't5'];
// kind (theo SYMBOL_DAY_KIND) -> cột tổng tháng; dẫn xuất từ chính SYMBOL_DAY_KIND để không lệch nguồn
const KIND_TO_COLUMN = Object.fromEntries(
  Object.values(SYMBOL_DAY_KIND).map(kind => [kind, `${kind}_days`])
);
KIND_TO_COLUMN.holiday_worked = 'holiday_worked_days';

const pad2 = value => String(value).padStart(2, '0');
const toNumber = (value, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const parseMonthYear = (month, year) => {
  const m = parseInt(month, 10);
  const y = parseInt(year, 10);
  if (!Number.isInteger(m) || m < 1 || m > 12 || !Number.isInteger(y) || y < 2000 || y > 2100) return null;
  return { month: m, year: y };
};

const isValidDateString = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const buildMonthDates = (month, year) => {
  const daysInMonth = new Date(year, month, 0).getDate();
  const monthPrefix = `${year}-${pad2(month)}`;
  return Array.from({ length: daysInMonth }, (_, index) => {
    const day = index + 1;
    const date = `${monthPrefix}-${pad2(day)}`;
    const weekday = new Date(year, month - 1, day).getDay();
    return { date, day, weekday, is_sunday: weekday === 0 };
  });
};

// Bản đồ ngày lễ trong tháng (Holiday.date .. Holiday.end_date)
const buildHolidayMap = (holidays, startDateStr, endDateStr) => {
  const map = {};
  (holidays || []).forEach(holiday => {
    const start = holiday?.date;
    const end = holiday?.end_date || start;
    if (!start || !end) return;
    const [sY, sM, sD] = start.split('-').map(Number);
    const [eY, eM, eD] = end.split('-').map(Number);
    const startDate = new Date(sY, sM - 1, sD);
    const endDate = new Date(eY, eM - 1, eD);
    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) return;

    let cursor = new Date(startDate);
    while (cursor <= endDate) {
      const key = `${cursor.getFullYear()}-${pad2(cursor.getMonth() + 1)}-${pad2(cursor.getDate())}`;
      if (key >= startDateStr && key <= endDateStr) map[key] = holiday;
      cursor.setDate(cursor.getDate() + 1);
    }
  });
  return map;
};

const resolveHolidayMultiplier = (holiday) => {
  const multiplier = Number(holiday?.work_multiplier);
  return Number.isFinite(multiplier) && multiplier > 0 ? multiplier : DEFAULT_HOLIDAY_MULTIPLIER;
};

const formatClock = (value) => {
  if (!value) return null;
  if (typeof value === 'string' && value.length === 5 && value.includes(':')) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  try {
    return date.toLocaleTimeString('vi-VN', {
      hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Ho_Chi_Minh',
    });
  } catch {
    return String(value);
  }
};

const resolveSymbol = (att, isHoliday) => {
  return resolveTimesheetSymbol(att, isHoliday);
};

// Giá trị hiệu lực: từng trường dùng entry nếu khác null, ngược lại dùng mặc định/gợi ý
// OP-3: khi tháng đã khóa và entry có frozen_t1/frozen_t5, giá trị đóng băng thắng
// (kể cả entry.t1/t5) để Settings đổi sau chốt không làm trôi T1/T5.
const mergeEffective = (entry, suggested, { useFrozen = false } = {}) => {
  const source = entry || {};
  const merged = {};
  HOUR_FIELDS.forEach(field => {
    const value = source[field];
    // Mặc định khi CHƯA có entry: T1/T5 lấy gợi ý, T2–T4 = 0 (chỉ tính sau khi Admin xác nhận)
    const fallback = field === 't1' || field === 't5' ? suggested[field] : 0;
    merged[field] = value === null || value === undefined ? fallback : value;
  });
  if (useFrozen) {
    if (source.frozen_t1 !== null && source.frozen_t1 !== undefined) merged.t1 = source.frozen_t1;
    if (source.frozen_t5 !== null && source.frozen_t5 !== undefined) merged.t5 = source.frozen_t5;
  }
  const credit = source.wfh_credit;
  merged.wfh_credit = credit === null || credit === undefined ? suggested.wfh_credit : credit;
  return merged;
};

const buildEntryView = (entry) => {
  if (!entry) return null;
  const plain = typeof entry.toObject === 'function' ? entry.toObject() : entry;
  return {
    t1: plain.t1 ?? null,
    t2: plain.t2 ?? null,
    t3: plain.t3 ?? null,
    t4: plain.t4 ?? null,
    t5: plain.t5 ?? null,
    wfh_credit: plain.wfh_credit ?? null,
    note: plain.note || '',
    updated_by_name: plain.updated_by_name || null,
    updated_at: plain.updated_at || null,
  };
};

const buildEmptyTotals = () => ({
  t1: 0, t2: 0, t3: 0, t4: 0, t5: 0,
  ct1_days: 0, ct2_days: 0, wfh_days: 0, wfh_credit: 0,
  annual_leave_days: 0, sick_leave_days: 0, special_leave_days: 0,
  maternity_leave_days: 0, compensatory_leave_days: 0, unpaid_leave_days: 0,
  other_days: 0, holiday_off_days: 0, holiday_worked_days: 0,
  holiday_paid_days: 0,
  unconfirmed_days: 0,
});

const round2 = value => Math.round((value + Number.EPSILON) * 100) / 100;

const buildSummaryRow = (totals, { user, standardDays, holidayMultiplier, isLocked }) => {
  const t1 = round2(totals.t1);
  const paidDaysReference = t1 / 8
    + totals.ct1_days + totals.ct2_days + totals.wfh_credit
    + totals.annual_leave_days + totals.sick_leave_days
    + totals.special_leave_days + totals.maternity_leave_days
    + totals.compensatory_leave_days
    + totals.holiday_paid_days;

  return {
    user_id: user._id,
    employee_code: user.employee_code || null,
    code: user.employee_code || null,
    full_name: user.full_name || null,
    department_name: user.department_id?.name || 'KTS',
    position: user.position || null,
    standard_days: standardDays,
    t1_hours: t1,
    t2_hours: round2(totals.t2),
    t3_hours: round2(totals.t3),
    t4_hours: round2(totals.t4),
    t5_hours: round2(totals.t5),
    ot_equivalent_hours: round2(
      totals.t2 + totals.t3 * 2 + totals.t4 * 2 + totals.t5 * holidayMultiplier
    ),
    ct1_days: round2(totals.ct1_days),
    ct2_days: round2(totals.ct2_days),
    wfh_days: round2(totals.wfh_days),
    wfh_credit: round2(totals.wfh_credit),
    annual_leave_days: round2(totals.annual_leave_days),
    sick_leave_days: round2(totals.sick_leave_days),
    special_leave_days: round2(totals.special_leave_days),
    maternity_leave_days: round2(totals.maternity_leave_days),
    compensatory_leave_days: round2(totals.compensatory_leave_days),
    unpaid_leave_days: round2(totals.unpaid_leave_days),
    other_days: round2(totals.other_days),
    holiday_off_days: round2(totals.holiday_off_days),
    holiday_worked_days: round2(totals.holiday_worked_days),
    paid_days_reference: round2(paidDaysReference),
    unconfirmed_days: totals.unconfirmed_days,
    is_locked: Boolean(isLocked),
  };
};

// Dựng toàn bộ payload cho GET /api/payroll-timesheet.
// lockRows/entryRows/userRows cho phép caller (hoặc test in-memory) truyền snapshot thay vì đọc DB
const buildMonthPayload = async ({ month, year }, { lockRows = null, entryRows: entryRowsOverride = null, userRows = null } = {}) => {
  const daysInMonth = new Date(year, month, 0).getDate();
  const startDateStr = `${year}-${pad2(month)}-01`;
  const endDateStr = `${year}-${pad2(month)}-${pad2(daysInMonth)}`;

  const userQuery = userRows === null
    ? User.find(getActiveEmploymentFilter({ is_attendance_exempt: { $ne: true } }))
    : null;
  if (userQuery) {
    userQuery
      .select('employee_code full_name position department_id department_ids role is_attendance_exempt employment_status is_active')
      .populate('department_id', 'name')
      .populate('department_ids', 'name')
      .sort({ employee_code: 1, full_name: 1 })
      .lean();
  }

  const [userCandidates, attendances, settings, holidays, lockRecords] = await Promise.all([
    userQuery === null ? Promise.resolve(userRows) : userQuery,
    Attendance.find({
      date: { $gte: startDateStr, $lte: endDateStr },
      // SE-2: ca rejected/pending_review không sinh giờ gợi ý T1-T5
      verification_status: { $nin: ['rejected', 'pending_review'] },
    })
      .select('user_id date check_in_time check_out_time check_in_type status notes work_units total_hours is_overnight verification_status shift_snapshot')
      .lean(),
    SystemSetting.findOne({ key: 'global' }).lean(),
    Holiday.find({
      $or: [
        { date: { $gte: startDateStr, $lte: endDateStr } },
        { end_date: { $gte: startDateStr, $lte: endDateStr } },
        { date: { $lte: startDateStr }, end_date: { $gte: endDateStr } },
      ],
    }).select('name date end_date is_paid work_multiplier').lean(),
    lockRows === null
      ? TimesheetLock.find({ month, year }).lean()
      : Promise.resolve(lockRows),
  ]);

  const users = userCandidates.filter(user => !isInactiveEmploymentStatus(user.employment_status));
  const windows = resolveWindows(settings);
  const holidayMap = buildHolidayMap(holidays, startDateStr, endDateStr);
  const calendarDays = buildMonthDates(month, year);
  const standardDays = calendarDays.filter(day => !day.is_sunday).length;

  const globalLock = lockRecords.find(lock => lock.user_id === null && lock.is_locked);
  const userLockMap = {};
  lockRecords.forEach(lock => {
    if (lock.user_id) userLockMap[String(lock.user_id)] = lock;
  });

  // entryStore có thể là mảng sống (test) hoặc lean array (production) -> luôn đọc lại tại thời điểm dựng
  const entryRows = entryRowsOverride === null
    ? await PayrollTimesheetEntry.find({ date: { $gte: startDateStr, $lte: endDateStr } }).lean()
    : entryRowsOverride;
  const entriesByUser = new Map();
  (entryRows || []).forEach(entry => {
    const key = String(entry.user_id);
    if (!entriesByUser.has(key)) entriesByUser.set(key, new Map());
    entriesByUser.get(key).set(entry.date, entry);
  });

  const attendancesByUser = new Map();
  // SE-2 (phòng thủ khi nguồn dữ liệu bỏ qua filter): loại ca chưa duyệt khỏi mọi gợi ý/tổng
  attendances
    .filter(att => !['rejected', 'pending_review'].includes(att.verification_status))
    .forEach(att => {
    const key = String(att.user_id);
    if (!attendancesByUser.has(key)) attendancesByUser.set(key, new Map());
    attendancesByUser.get(key).set(att.date, att);
  });

  const summary = [];
  const days = [];

  users.forEach(user => {
    const userIdStr = String(user._id);
    const userAttMap = attendancesByUser.get(userIdStr) || new Map();
    const userEntryMap = entriesByUser.get(userIdStr) || new Map();
    const userLock = userLockMap[userIdStr];
    const isLocked = Boolean(globalLock || (userLock && userLock.is_locked));
    const totals = buildEmptyTotals();
    let holidayMultiplier = DEFAULT_HOLIDAY_MULTIPLIER;

    calendarDays.forEach(calendarDay => {
      const { date, weekday, is_sunday } = calendarDay;
      const att = userAttMap.get(date) || null;
      const holiday = holidayMap[date] || null;
      const isHoliday = Boolean(holiday);
      const symbol = resolveSymbol(att, isHoliday);
      const entry = userEntryMap.get(date) || null;

      // OP-13: ca đã chốt dùng mốc ca đóng băng trong shift_snapshot; ca cũ chưa
      // có snapshot dùng windows từ Settings hiện hành như trước.
      const attWindows = att?.shift_snapshot ? resolveWindows(att.shift_snapshot) : windows;
      const suggested = suggestDayHours({ symbol, att, date, weekday, isHoliday, windows: attWindows });
      const effective = mergeEffective(entry, suggested, { useFrozen: isLocked });
      // Payload ổn định hoàn toàn khi đã khóa: gợi ý T1/T5 cũng theo giá trị đóng băng.
      if (isLocked && entry) {
        if (entry.frozen_t1 !== null && entry.frozen_t1 !== undefined) suggested.t1 = entry.frozen_t1;
        if (entry.frozen_t5 !== null && entry.frozen_t5 !== undefined) suggested.t5 = entry.frozen_t5;
      }
      const hasSuggestion = suggested.t2 > 0 || suggested.t3 > 0 || suggested.t4 > 0;

      // days[] chỉ chứa ngày T2–T7, cộng thêm CN/lễ nếu có dữ liệu chấm công hoặc ký hiệu
      const includeDay = !is_sunday || Boolean(att) || Boolean(symbol);
      if (includeDay) {
        days.push({
          user_id: user._id,
          date,
          weekday,
          is_sunday,
          is_holiday: isHoliday,
          holiday_name: holiday ? holiday.name : null,
          symbol,
          check_in: att?.check_in_time ? new Date(att.check_in_time).toISOString() : null,
          check_out: att?.check_out_time ? new Date(att.check_out_time).toISOString() : null,
          check_in_type: att?.check_in_type || 'office',
          kind: suggested.kind,
          suggested,
          effective,
          flags: suggested.flags,
          entry: buildEntryView(entry),
        });
      }

      // Cộng tổng theo giá trị hiệu lực
      HOUR_FIELDS.forEach(field => { totals[field] += toNumber(effective[field]); });
      const column = KIND_TO_COLUMN[suggested.kind];
      if (column) totals[column] += 1;
      if (suggested.kind === 'wfh') totals.wfh_credit += toNumber(effective.wfh_credit, 0.5);
      if (suggested.kind === 'holiday_off' && !is_sunday) totals.holiday_paid_days += 1;
      if (suggested.kind === 'holiday_worked') {
        holidayMultiplier = resolveHolidayMultiplier(holiday);
        if (!is_sunday) totals.holiday_paid_days += 1;
      }
      if (hasSuggestion && !entry) totals.unconfirmed_days += 1;
    });

    summary.push(buildSummaryRow(totals, { user, standardDays, holidayMultiplier, isLocked }));
  });

  return {
    month,
    year,
    windows,
    standard_days: standardDays,
    global_locked: Boolean(globalLock),
    summary,
    days,
  };
};

module.exports = {
  DEFAULT_HOLIDAY_MULTIPLIER,
  KIND_TO_COLUMN,
  SYMBOL_DAY_KIND,
  parseMonthYear,
  isValidDateString,
  buildMonthDates,
  buildHolidayMap,
  resolveSymbol,
  mergeEffective,
  buildSummaryRow,
  buildEmptyTotals,
  roundQuarter,
  parseClock,
  REGULATION_WINDOWS,
  buildMonthPayload,
};
