// controllers/payrollTimesheetController.js — Chốt công tháng T1–T5 (Admin only)
// Đọc: gợi ý tự động + entry đã xác nhận. Ghi: upsert/xóa entry, xác nhận hàng loạt, xuất Excel.

const ExcelJS = require('exceljs');
const User = require('../models/User');
const PayrollTimesheetEntry = require('../models/PayrollTimesheetEntry');
const { getActiveEmploymentFilter } = require('../utils/employmentStatus');
const {
  withTimesheetTransaction,
} = require('../services/requestWorkflowService');
const {
  buildMonthPayload,
  parseMonthYear,
  isValidDateString,
} = require('../services/payrollTimesheetService');
const { logAction } = require('../utils/auditLogger');

// Giới hạn giờ theo Quy chế ET-HR-2027 (brief §4B)
const HOUR_LIMITS = { t1: 8, t2: 8, t3: 16, t4: 8, t5: 16 };
const WFH_CREDITS = [0, 0.5, 1];
const NOTE_MAX_LENGTH = 500;

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const fail = (res, status, message) => res.status(status).json({ error: message });

const isQuarterStep = (value) => {
  const scaled = value * 4;
  return Math.abs(scaled - Math.round(scaled)) < 1e-6;
};

const isValidHour = (field, value) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > HOUR_LIMITS[field]) return false;
  // T1 (giờ làm tiêu chuẩn) cho phép tối đa 2 chữ số thập phân khi Admin nhập giờ thực tế;
  // T2–T5 (OT/lễ/đêm theo Quy chế) vẫn giữ bước 0,25h.
  if (field === 't1') return Math.abs(parsed * 100 - Math.round(parsed * 100)) < 1e-6;
  return isQuarterStep(parsed);
};

// Chỉ nhận đúng các field cho phép (chống mass assignment)
const pickEntryPayload = (body) => {
  const payload = {};
  Object.keys(HOUR_LIMITS).forEach(field => {
    if (body[field] !== undefined) payload[field] = body[field];
  });
  if (body.wfh_credit !== undefined) payload.wfh_credit = body.wfh_credit;
  if (body.note !== undefined) payload.note = body.note;
  return payload;
};

const validateEntryPayload = (payload) => {
  for (const field of Object.keys(HOUR_LIMITS)) {
    if (payload[field] === undefined || payload[field] === null) continue;
    if (!isValidHour(field, payload[field])) {
      return field === 't1'
        ? `Giờ T1 không hợp lệ (từ 0 đến ${HOUR_LIMITS.t1}, tối đa 2 chữ số thập phân).`
        : `Giờ ${field.toUpperCase()} không hợp lệ (từ 0 đến ${HOUR_LIMITS[field]}, bước 0,25).`;
    }
  }
  if (payload.wfh_credit !== undefined && payload.wfh_credit !== null
    && !WFH_CREDITS.includes(Number(payload.wfh_credit))) {
    return 'Công WFH chỉ nhận 0, 0.5 hoặc 1.';
  }
  if (payload.note !== undefined && payload.note !== null
    && String(payload.note).length > NOTE_MAX_LENGTH) {
    return `Ghi chú tối đa ${NOTE_MAX_LENGTH} ký tự.`;
  }
  return null;
};

// Chặn ghi khi tháng đã chốt (toàn cục hoặc của chính nhân sự đó).
// Môi trường thật: mọi lệnh ghi nằm trong transaction kèm guard theo từng userId thực tế
// (withTimesheetTransaction truyền session thật, fail-closed). Test in-memory truyền
// snapshot lockRows qua req.__payrollTest -> kiểm tra tại chỗ rồi chạy fn trực tiếp (không tx).
const assertSnapshotNotLocked = (lockRows, dates, userIds) => {
  const months = new Set((dates || []).map(d => String(d).slice(0, 7)));
  const locked = lockRows.some(lock => {
    if (!lock?.is_locked) return false;
    const lockMonth = (lock.month != null && lock.year != null)
      ? `${lock.year}-${String(lock.month).padStart(2, '0')}` : null;
    if (lockMonth && months.size > 0 && !months.has(lockMonth)) return false;
    return lock.user_id === null
      || (userIds || []).some(uid => String(lock.user_id) === String(uid));
  });
  if (locked) {
    const lockError = new Error('Bảng công tháng này đã bị chốt khóa. Không thể thay đổi dữ liệu chốt công T1–T5.');
    lockError.statusCode = 403;
    throw lockError;
  }
};

const runGuardedWrite = async (req, dates, userIds, fn) => {
  const lockRows = testLockRows(req);
  if (Array.isArray(lockRows)) {
    assertSnapshotNotLocked(lockRows, dates, userIds);
    return fn(null);
  }
  return withTimesheetTransaction({ dates, userIds, fn });
};

const findActiveUser = async (userId, knownUsers = null) => {
  if (!userId || typeof userId !== 'string') return null;
  if (Array.isArray(knownUsers)) {
    return knownUsers.find(user => String(user._id) === String(userId)) || null;
  }
  const user = await User.findOne({ _id: userId, ...getActiveEmploymentFilter({ is_attendance_exempt: { $ne: true } }) })
    .select('employee_code full_name role is_active employment_status is_attendance_exempt')
    .lean();
  return user || null;
};

// Test in-memory tiêm snapshot qua req.__payroll* (xem tests/integration/payrollTimesheetHttp.test.js);
// môi trường thật luôn để trống -> controller đọc DB như bình thường.
const testSnapshot = req => (req?.__payrollTest
  ? { lockRows: req.__payrollLocks, entryRows: req.__payrollEntries, userRows: req.__payrollUsers }
  : {});
const testLockRows = req => (req?.__payrollTest ? req.__payrollLocks : null);
const testUsers = req => (req?.__payrollTest ? req.__payrollUsers : null);
const pendingDates = pending => [...new Set(pending.map(day => day.date))].sort();

// BE2-1: snapshot entry để ghi audit old/new cùng transaction với mutation
const entrySnapshot = (entry) => (entry ? {
  t1: entry.t1 ?? null, t2: entry.t2 ?? null, t3: entry.t3 ?? null,
  t4: entry.t4 ?? null, t5: entry.t5 ?? null,
  wfh_credit: entry.wfh_credit ?? null, note: entry.note || '',
} : null);

const readOldEntry = async (req, session, userId, date) => {
  if (session) {
    let query = PayrollTimesheetEntry.findOne({ user_id: userId, date });
    if (query && typeof query.session === 'function') query = query.session(session);
    if (query && typeof query.lean === 'function') query = query.lean();
    return query;
  }
  const rows = testSnapshot(req).entryRows;
  return (Array.isArray(rows)
    ? rows.find(row => String(row.user_id) === String(userId) && row.date === date)
    : null) || null;
};

// GET /api/payroll-timesheet?month=12&year=2026
const getPayrollTimesheet = async (req, res) => {
  const period = parseMonthYear(req.query.month, req.query.year);
  if (!period) return fail(res, 400, 'Tháng hoặc năm không hợp lệ.');

  try {
    const payload = await buildMonthPayload(period, testSnapshot(req));
    return res.json(payload);
  } catch (error) {
    console.error('getPayrollTimesheet error:', error);
    return fail(res, 500, 'Lỗi tải dữ liệu chốt công T1–T5.');
  }
};

// PUT /api/payroll-timesheet/entry
const upsertEntry = async (req, res) => {
  const { user_id, date } = req.body || {};
  if (!user_id) return fail(res, 400, 'Nhân sự (user_id) là bắt buộc.');
  if (!isValidDateString(date)) return fail(res, 400, 'Ngày không hợp lệ (định dạng YYYY-MM-DD).');

  const payload = pickEntryPayload(req.body || {});
  const validationError = validateEntryPayload(payload);
  if (validationError) return fail(res, 400, validationError);

  try {
    const user = await findActiveUser(String(user_id), testUsers(req));
    if (!user) return fail(res, 400, 'Nhân sự không tồn tại, đã nghỉ việc hoặc được miễn chấm công.');

    const update = {
      updated_by: req.user._id,
      updated_by_name: req.user.full_name || null,
    };
    Object.keys(payload).forEach(field => {
      update[field] = payload[field] === undefined ? null : payload[field];
    });

    const entry = await runGuardedWrite(req, [date], [String(user._id)], async (session) => {
      const oldEntry = await readOldEntry(req, session, user._id, date);
      const oldSnapshot = entrySnapshot(oldEntry);
      const saved = await PayrollTimesheetEntry.findOneAndUpdate(
        { user_id: user._id, date },
        { $set: update },
        { upsert: true, new: true, setDefaultsOnInsert: true, ...(session ? { session } : {}) }
      );
      // BE2-1: audit trong cùng transaction — strict để lỗi audit rollback cả upsert
      await logAction({
        performed_by: req.user._id,
        action: 'PAYROLL_ENTRY_UPSERT',
        target_model: 'PayrollTimesheetEntry',
        target_id: saved?._id,
        description: `Chốt công T1-T5: nhân sự ${user._id} ngày ${date}`,
        old_values: oldSnapshot,
        new_values: entrySnapshot(saved),
        req,
        session,
        strict: true,
      });
      return saved;
    });

    return res.json({
      message: 'Đã lưu xác nhận giờ công.',
      entry: {
        t1: entry.t1 ?? null,
        t2: entry.t2 ?? null,
        t3: entry.t3 ?? null,
        t4: entry.t4 ?? null,
        t5: entry.t5 ?? null,
        wfh_credit: entry.wfh_credit ?? null,
        note: entry.note || '',
        updated_by_name: entry.updated_by_name || null,
        updated_at: entry.updated_at || null,
      },
    });
  } catch (error) {
    if (error.statusCode === 403) return fail(res, 403, error.message);
    console.error('upsertEntry error:', error);
    return fail(res, 500, 'Lỗi lưu xác nhận giờ công.');
  }
};

// DELETE /api/payroll-timesheet/entry/:userId/:date
const deleteEntry = async (req, res) => {
  const { userId, date } = req.params;
  // OP-4/BE2-1: DELETE bắt buộc reason dạng chuỗi khác rỗng (ghi vào audit)
  const reason = req.body?.reason;
  if (typeof reason !== 'string' || !reason.trim()) {
    return fail(res, 400, 'Vui lòng nhập lý do xóa xác nhận giờ công.');
  }
  if (!isValidDateString(date)) return fail(res, 400, 'Ngày không hợp lệ (định dạng YYYY-MM-DD).');

  try {
    const user = await findActiveUser(String(userId), testUsers(req));
    if (!user) return fail(res, 400, 'Nhân sự không tồn tại, đã nghỉ việc hoặc được miễn chấm công.');

    await runGuardedWrite(req, [date], [String(user._id)], async (session) => {
      const oldEntry = await readOldEntry(req, session, user._id, date);
      const result = await PayrollTimesheetEntry.deleteOne(
        { user_id: user._id, date },
        session ? { session } : undefined
      );
      if (oldEntry) {
        // BE2-1: audit trong cùng transaction — strict để lỗi audit rollback cả delete
        await logAction({
          performed_by: req.user._id,
          action: 'PAYROLL_ENTRY_DELETE',
          target_model: 'PayrollTimesheetEntry',
          target_id: oldEntry._id,
          description: `Xóa xác nhận chốt công: nhân sự ${user._id} ngày ${date}`,
          old_values: entrySnapshot(oldEntry),
          new_values: { reason: reason.trim(), deleted: true },
          req,
          session,
          strict: true,
        });
      }
      return result;
    });

    return res.json({ message: 'Đã xóa xác nhận, ngày này trở về giá trị tự động.' });
  } catch (error) {
    if (error.statusCode === 403) return fail(res, 403, error.message);
    console.error('deleteEntry error:', error);
    return fail(res, 500, 'Lỗi xóa xác nhận giờ công.');
  }
};

// POST /api/payroll-timesheet/confirm-suggestions  body { month, year, user_id? }
const confirmSuggestions = async (req, res) => {
  const period = parseMonthYear(req.body?.month, req.body?.year);
  if (!period) return fail(res, 400, 'Tháng hoặc năm không hợp lệ.');
  const { month, year } = period;
  const requestedUserId = req.body?.user_id ? String(req.body.user_id) : null;

  try {
    if (requestedUserId) {
      const user = await findActiveUser(requestedUserId, testUsers(req));
      if (!user) return fail(res, 400, 'Nhân sự không tồn tại, đã nghỉ việc hoặc được miễn chấm công.');
    }

    const payload = await buildMonthPayload(period, testSnapshot(req));
    const targets = requestedUserId
      ? payload.days.filter(day => String(day.user_id) === requestedUserId)
      : payload.days;

    const pending = targets.filter(day => !day.entry
      && (day.suggested.t2 > 0 || day.suggested.t3 > 0 || day.suggested.t4 > 0));

    // Chặn ghi nếu tháng đã chốt (kể cả khi không có ngày nào cần xác nhận):
    // guard theo từng user thực tế trong pending (confirm-all không truyền null nữa).
    const guardDates = pending.length > 0
      ? pendingDates(pending)
      : [`${year}-${String(month).padStart(2, '0')}-01`];
    const guardUserIds = pending.length > 0
      ? [...new Set(pending.map(day => String(day.user_id)))]
      : [];

    let created = 0;
    await runGuardedWrite(req, guardDates, guardUserIds, async (session) => {
      if (pending.length === 0) return;
      const bulk = pending.map(day => ({
        updateOne: {
          filter: { user_id: day.user_id, date: day.date },
          update: {
            $setOnInsert: {
              user_id: day.user_id,
              date: day.date,
              t1: day.suggested.t1,
              t2: day.suggested.t2,
              t3: day.suggested.t3,
              t4: day.suggested.t4,
              t5: day.suggested.t5,
              updated_by: req.user._id,
              updated_by_name: req.user.full_name || null,
            },
          },
          upsert: true,
        },
      }));
      const result = await PayrollTimesheetEntry.bulkWrite(bulk, session ? { session } : undefined);
      created = result?.upsertedCount ?? pending.length;
      // BE2-1: audit xác nhận hàng loạt trong cùng transaction (strict)
      await logAction({
        performed_by: req.user._id,
        action: 'PAYROLL_CONFIRM_SUGGESTIONS',
        target_model: 'PayrollTimesheetEntry',
        description: `Xác nhận ${created} ngày gợi ý T2-T4 tháng ${month}/${year}`,
        new_values: {
          month, year, created,
          user_ids: guardUserIds,
          dates: [...new Set(pending.map(day => day.date))].sort(),
        },
        req,
        session,
        strict: true,
      });
    });

    if (pending.length === 0) {
      return res.json({ message: 'Không có ngày nào cần xác nhận.', created: 0 });
    }

    return res.json({
      message: `Đã xác nhận ${created} ngày có giờ gợi ý T2–T4.`,
      created,
    });
  } catch (error) {
    if (error.statusCode === 403) return fail(res, 403, error.message);
    console.error('confirmSuggestions error:', error);
    return fail(res, 500, 'Lỗi xác nhận giờ gợi ý.');
  }
};

const EXPORT_HEADERS = [
  { header: 'STT', key: 'stt', width: 6 },
  { header: 'Mã NV', key: 'code', width: 12 },
  { header: 'Họ và tên', key: 'full_name', width: 24 },
  { header: 'Phòng ban', key: 'department_name', width: 20 },
  { header: 'Chức vụ', key: 'position', width: 18 },
  { header: 'Ngày công chuẩn (A1)', key: 'standard_days', width: 14 },
  { header: 'T1 (giờ)', key: 't1_hours', width: 10 },
  { header: 'T1/8 (công)', key: 't1_days', width: 11 },
  { header: 'T2 (giờ)', key: 't2_hours', width: 10 },
  { header: 'T3 (giờ)', key: 't3_hours', width: 10 },
  { header: 'T4 (giờ)', key: 't4_hours', width: 10 },
  { header: 'T5 (giờ)', key: 't5_hours', width: 10 },
  { header: 'Giờ quy đổi OT', key: 'ot_equivalent_hours', width: 14 },
  { header: 'CT1 (ngày)', key: 'ct1_days', width: 11 },
  { header: 'CT2 (ngày)', key: 'ct2_days', width: 11 },
  { header: 'WFH (ngày)', key: 'wfh_days', width: 11 },
  { header: 'WFH (công)', key: 'wfh_credit', width: 11 },
  { header: 'P (ngày)', key: 'annual_leave_days', width: 10 },
  { header: 'O (ngày)', key: 'sick_leave_days', width: 10 },
  { header: 'VR (ngày)', key: 'special_leave_days', width: 10 },
  { header: 'TS (ngày)', key: 'maternity_leave_days', width: 10 },
  { header: 'NB (ngày)', key: 'compensatory_leave_days', width: 10 },
  { header: 'KL (ngày)', key: 'unpaid_leave_days', width: 10 },
  { header: 'Lễ (ngày)', key: 'holiday_off_days', width: 10 },
  { header: 'Tổng công tham chiếu', key: 'paid_days_reference', width: 16 },
  { header: 'Chưa xác nhận (ngày)', key: 'unconfirmed_days', width: 14 },
];

const SUM_KEYS = EXPORT_HEADERS
  .map(column => column.key)
  .filter(key => !['stt', 'code', 'full_name', 'department_name', 'position', 't1_days'].includes(key));

const styleExportSheet = (sheet, { windows, totalRowNumber }) => {
  sheet.views = [{ state: 'frozen', ySplit: 2 }];
  sheet.getRow(1).height = 26;
  sheet.getRow(1).eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E79' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });
  sheet.getRow(2).height = 20;
  sheet.getRow(2).eachCell(cell => {
    cell.font = { bold: true, size: 10 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDDEBF7' } };
    cell.alignment = { horizontal: 'center' };
  });

  for (let rowIndex = 3; rowIndex <= totalRowNumber; rowIndex += 1) {
    const row = sheet.getRow(rowIndex);
    row.eachCell(cell => {
      cell.font = { size: 10 };
      cell.alignment = { vertical: 'middle' };
    });
  }

  const totalRow = sheet.getRow(totalRowNumber);
  totalRow.eachCell(cell => {
    cell.font = { bold: true, size: 10 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
  });

  const footnoteStart = totalRowNumber + 2;
  const footnotes = [
    'Ghi chú 1: Giờ quy đổi OT = T2 + T3×2 + T4×2 + T5×hệ số ngày lễ (mặc định 1,5). Tổng công tham chiếu = T1/8 + CT1 + CT2 + WFH(công) + P + O + VR + TS + NB + ngày lễ T2–T7.',
    `Ghi chú 2: Nguồn cửa sổ giờ — ${windows.from_settings ? 'Cài đặt ca làm việc' : 'mặc định Quy chế ET-HR-2027'}: ca sáng ${windows.work_start}–${windows.lunch_start}, ca chiều ${windows.lunch_end}–${windows.work_end}; OT ${windows.ot[0]}–${windows.ot[1]}; ban đêm ${windows.night[0]}–${windows.night[1]}.`,
    'Ghi chú 3: T2–T4 chỉ tính sau khi Admin xác nhận. T1 và T5 tự động từ dữ liệu chấm công. Tháng đã chốt công không thể chỉnh sửa.',
  ];
  footnotes.forEach((text, index) => {
    const row = sheet.getRow(footnoteStart + index);
    row.getCell(1).value = text;
    row.getCell(1).font = { italic: true, size: 9, color: { argb: 'FF595959' } };
    row.height = 16;
  });
};

// GET /api/payroll-timesheet/export?month=&year=
const exportPayrollTimesheet = async (req, res) => {
  const period = parseMonthYear(req.query.month, req.query.year);
  if (!period) return fail(res, 400, 'Tháng hoặc năm không hợp lệ.');
  const { month, year } = period;

  try {
    const payload = await buildMonthPayload(period, testSnapshot(req));
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'ET Office Portal';
    workbook.created = new Date();

    const sheet = workbook.addWorksheet('Chốt công T1-T5');
    sheet.columns = EXPORT_HEADERS;

    const rows = payload.summary.map((row, index) => {
      const plain = { ...row, stt: index + 1, t1_days: row.t1_hours / 8 };
      SUM_KEYS.forEach(key => { plain[key] = Number(row[key]) || 0; });
      return plain;
    });

    const totalRow = { stt: '', code: 'TỔNG CỘNG', full_name: '', department_name: '', position: '' };
    SUM_KEYS.forEach(key => {
      totalRow[key] = rows.reduce((sum, row) => sum + (Number(row[key]) || 0), 0);
    });
    totalRow.t1_days = (totalRow.t1_hours || 0) / 8;

    sheet.addRows(rows);
    sheet.addRow(totalRow);
    const totalRowNumber = rows.length + 3;

    SUM_KEYS.forEach(key => {
      sheet.getColumn(key).numFmt = '0.00';
    });
    sheet.getColumn('stt').numFmt = '0';
    sheet.getColumn('unconfirmed_days').numFmt = '0';

    styleExportSheet(sheet, { windows: payload.windows, totalRowNumber });

    const buffer = await workbook.xlsx.writeBuffer();
    const filename = `Chot_cong_T1-T5_${String(month).padStart(2, '0')}-${year}.xlsx`;

    res.setHeader('Content-Type', XLSX_MIME);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    return res.send(Buffer.from(buffer));
  } catch (error) {
    console.error('exportPayrollTimesheet error:', error);
    return fail(res, 500, 'Lỗi xuất Excel bảng chốt công T1–T5.');
  }
};

module.exports = {
  HOUR_LIMITS,
  WFH_CREDITS,
  EXPORT_HEADERS,
  isQuarterStep,
  isValidHour,
  pickEntryPayload,
  validateEntryPayload,
  getPayrollTimesheet,
  upsertEntry,
  deleteEntry,
  confirmSuggestions,
  exportPayrollTimesheet,
};
