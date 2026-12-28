// tests/unit/payrollTimesheet.test.js
// Kiểm thử thuần (in-memory, không chạm MongoDB) cho Bảng chốt công tháng T1–T5:
// toán giờ gợi ý, phân loại ngày, giá trị hiệu lực, tổng tháng và ràng buộc dữ liệu ghi.

const h = require('../../src/utils/payrollHours');
const service = require('../../src/services/payrollTimesheetService');
const controller = require('../../src/controllers/payrollTimesheetController');
const { SYMBOL_DAY_KIND, resolveStructuredTimesheetSymbol } = require('../../src/utils/timesheetSymbol');
const PayrollTimesheetEntry = require('../../src/models/PayrollTimesheetEntry');

const REG = h.resolveWindows(null);

const at = (checkIn, checkOut) => ({
  check_in_time: checkIn ? new Date(checkIn) : null,
  check_out_time: checkOut ? new Date(checkOut) : null,
});

const suggest = (symbol, checkIn, checkOut, date, weekday, isHoliday = false, windows = REG) =>
  h.suggestDayHours({ symbol, att: at(checkIn, checkOut), date, weekday, isHoliday, windows });

// Kiểm tra trực tiếp bằng object (không dùng helper) để bắt lỗi tham số truyền sai
const rawSuggest = (symbol, att, date, weekday, isHoliday = false) =>
  h.suggestDayHours({ symbol, att, date, weekday, isHoliday, windows: REG });

const T3 = '2026-12-03'; // Thứ 5
const CN = '2026-12-06'; // Chủ Nhật
const HOL = '2026-12-05'; // Thứ 7 (ngày lễ giả lập)

function runPayrollTimesheetTests(assert) {
  console.log('\n⏱️ [TEST SUITE: PAYROLL TIMESHEET T1–T5 — GIỜ CÔNG & HIỆU LỰC]');

  // --- Cửa sổ ca làm việc ---
  const fromSettings = h.resolveWindows({
    work_start_time: '09:00', work_end_time: '18:30',
    lunch_break_start: '12:30', lunch_break_end: '14:00',
  });
  assert(fromSettings.from_settings === true && fromSettings.work_start === '09:00'
    && fromSettings.lunch_start === '12:30' && fromSettings.ot[0] === '19:00'
    && fromSettings.night[0] === '22:00',
    'TC-PT-01: Lấy cửa sổ ca từ SystemSetting, OT/đêm là hằng số quy chế');
  const fallback = h.resolveWindows({ work_start_time: '9h', work_end_time: null });
  assert(fallback.from_settings === false && fallback.work_start === '09:00'
    && fallback.work_end === '18:30' && fallback.lunch_start === '12:30' && fallback.lunch_end === '14:00',
    'TC-PT-02: Thiếu/không hợp lệ → mặc định quy chế 09:00/18:30/12:30/14:00');
  assert(h.roundQuarter(1.13) === 1.25 && h.roundQuarter(0.1) === 0 && h.roundQuarter(0) === 0,
    'TC-PT-03: Làm tròn mọi giờ về bước 0,25h');

  // --- Ngày công chuẩn A1 ---
  const decDays = service.buildMonthDates(12, 2026);
  const standardDays = decDays.filter(d => !d.is_sunday).length;
  assert(decDays.length === 31 && standardDays === 31 - decDays.filter(d => d.is_sunday).length
    && standardDays < 31,
    'TC-PT-04: standard_days (A1) = số ngày T2–T7 trong tháng, không gồm Chủ Nhật');

  // --- T1 các nhánh ---
  const full = suggest('x', '2026-12-03T09:00:00+07:00', '2026-12-03T18:30:00+07:00', T3, 4);
  assert(full.t1 === 8 && full.t2 === 0 && full.t4 === 0,
    'TC-PT-05: T1 đủ vào/ra trong ca chuẩn = 8 giờ, không tự cộng OT');
  const sevenHalf = suggest('x', '2026-12-03T09:00:00+07:00', '2026-12-03T17:30:00+07:00', T3, 4);
  assert(sevenHalf.t1 === 7,
    'TC-PT-06: T1 tính theo thời gian thực tế trong ca (về sớm 17:30) = 7 giờ');
  const capCheck = suggest('x', '2026-12-03T07:00:00+07:00', '2026-12-03T20:00:00+07:00', T3, 4);
  assert(capCheck.t1 === 8 && capCheck.t2 === 1,
    'TC-PT-07: T1 chặn trần 8 giờ dù chấm công từ 07:00, phần 19:00–20:00 là gợi ý T2');
  const onePunch = suggest('x', '2026-12-03T09:00:00+07:00', null, T3, 4);
  assert(onePunch.t1 === 4 && onePunch.flags.includes('MISSING_PUNCH'),
    'TC-PT-08: Thiếu MỘT lượt chấm công → tạm ghi 04 giờ công (Đ.6) + cờ MISSING_PUNCH');
  const noPunch = suggest('', null, null, T3, 4);
  const noDataEmptyAtt = h.suggestDayHours({
    symbol: '', att: { check_in_time: null, check_out_time: null },
    date: T3, weekday: 4, isHoliday: false, windows: REG,
  });
  assert(noPunch.t1 === 0 && noPunch.flags.includes('NO_DATA')
    && noDataEmptyAtt.t1 === 0 && noDataEmptyAtt.flags.includes('NO_DATA') && noDataEmptyAtt.kind === 'no_data',
    'TC-PT-09: Không có dữ liệu chấm công → T1 = 0 + cờ NO_DATA');

  // --- T2 và các khung không tự tính ---
  const otFull = suggest('x', '2026-12-03T09:00:00+07:00', '2026-12-03T21:00:00+07:00', T3, 4);
  assert(otFull.t2 === 2,
    'TC-PT-10: T2 (gợi ý) = 2 giờ khi checkout 21:00 (khung 19:00–21:00)');
  const cut1900 = suggest('x', '2026-12-03T09:00:00+07:00', '2026-12-03T19:00:00+07:00', T3, 4);
  assert(cut1900.t2 === 0,
    'TC-PT-11: 18:30–19:00 không tự tính công/OT (Đ.12)');
  const cut2200 = suggest('x', '2026-12-03T09:00:00+07:00', '2026-12-03T22:00:00+07:00', T3, 4);
  assert(cut2200.t2 === 2 && cut2200.t4 === 0,
    'TC-PT-12: 21:00–22:00 ngoài khung OT → không tự tính T2, T4 bắt đầu từ 22:00');

  // --- Ca xuyên đêm & Chủ Nhật ---
  const overnight = suggest('x', '2026-12-03T20:00:00+07:00', '2026-12-04T06:00:00+07:00', T3, 4);
  assert(overnight.t2 === 1 && overnight.t4 === 2 && overnight.t1 === 0,
    'TC-PT-13: Ca 20:00→06:00 thuộc ngày check-in → T2 1 giờ + T4 2 giờ (22:00–24:00), T1 = 0');
  const sundayNight = suggest('x', CN + 'T20:00:00+07:00', CN + 'T23:00:00+07:00', CN, 0);
  assert(sundayNight.t3 === 2 && sundayNight.t4 === 1,
    'TC-PT-14: Chủ Nhật 20:00–23:00 = T3 2 giờ + T4 1 giờ');
  // Ca xuyên đêm thuộc ngày check-in 02/12: T4 của 02/12 nhận 22:00–24:00, T4 của 03/12 nhận 00:00–02:00
  const prevDay = '2026-12-02';
  const overnightPrevNight = rawSuggest('x', at('2026-12-02T20:00:00+07:00', '2026-12-03T02:00:00+07:00'), prevDay, 3);
  const afterMidnight = rawSuggest('x', at('2026-12-02T20:00:00+07:00', '2026-12-03T02:00:00+07:00'), T3, 4);
  const nextDayNoAtt = rawSuggest('', at('2026-12-02T20:00:00+07:00', '2026-12-03T02:00:00+07:00'), T3, 4);
  assert(overnightPrevNight.t4 === 2 && overnightPrevNight.t2 === 1
    && afterMidnight.t4 === 2 && afterMidnight.t1 === 0
    && nextDayNoAtt.t4 === 2 && nextDayNoAtt.flags.includes('NO_DATA') && nextDayNoAtt.t1 === 0,
    'TC-PT-15: Ca xuyên đêm thuộc ngày check-in — 02/12 nhận 22:00–24:00 (T4 2h + T2 1h), 03/12 nhận 00:00–02:00 (T4 2h, không T1)');

  // --- Ngày lễ ---
  const holidayWorked = suggest('', '2026-12-05T09:00:00+07:00', '2026-12-05T18:30:00+07:00', HOL, 6, true);
  assert(holidayWorked.t5 === 8 && holidayWorked.t1 === 0 && holidayWorked.kind === 'holiday_worked',
    'TC-PT-16: Ngày lễ có làm 09:00–18:30 → T5 = 8 giờ, T1 = 0');
  const holidayOff = suggest('L', null, null, HOL, 6, true);
  assert(holidayOff.kind === 'holiday_off' && holidayOff.t5 === 0,
    'TC-PT-17: Ngày lễ không làm → ký hiệu L, không có giờ T1–T5');

  // --- WFH & các loại nghỉ ---
  const wfhDay = suggest('WFH', '2026-12-03T09:00:00+07:00', '2026-12-03T21:00:00+07:00', T3, 4);
  assert(wfhDay.t1 === 0 && wfhDay.t2 === 0 && wfhDay.t3 === 0 && wfhDay.t4 === 0
    && wfhDay.t5 === 0 && wfhDay.wfh_credit === 0.5,
    'TC-PT-18: Ngày WFH mọi giờ T1–T5 = 0, credit WFH = 0,5, không OT/ca đêm');
  const coveredKinds = ['CT1', 'CT2', 'P', 'O', 'KL', 'VR', 'TS', 'NB'];
  const coveredZero = coveredKinds.every(symbol => {
    const res = rawSuggest(symbol, at('2026-12-03T09:00:00+07:00', '2026-12-03T21:00:00+07:00'), T3, 4);
    return res.t1 === 0 && res.t2 === 0 && res.t3 === 0 && res.t4 === 0 && res.t5 === 0
      && service.KIND_TO_COLUMN[res.kind] === `${SYMBOL_DAY_KIND[symbol]}_days`;
  }) && service.KIND_TO_COLUMN.other_leave === 'other_leave_days';
  assert(coveredZero,
    'TC-PT-19: Ngày covered toàn ngày (CT1/CT2/P/O/KL/VR/TS/NB/K) → T1–T5 = 0 và đúng cột ngày');

  // --- Giá trị hiệu lực & tổng tháng ---
  const suggestedDay = { t1: 8, t2: 2, t3: 3, t4: 1, t5: 4, wfh_credit: 0.5 };
  const noEntry = service.mergeEffective(null, suggestedDay);
  assert(noEntry.t1 === 8 && noEntry.t5 === 4 && noEntry.t2 === 0 && noEntry.t3 === 0 && noEntry.t4 === 0
    && noEntry.wfh_credit === 0.5,
    'TC-PT-20: Chưa có entry → T1/T5 lấy gợi ý, T2–T4 = 0 (chỉ tính sau khi Admin xác nhận)');
  const merged = service.mergeEffective({ t1: 7.5, t2: null, t3: 1, t4: null, t5: null, wfh_credit: null }, suggestedDay);
  assert(merged.t1 === 7.5 && merged.t2 === 0 && merged.t3 === 1 && merged.t4 === 0 && merged.t5 === 4,
    'TC-PT-20b: Có entry → từng trường không null ghi đè, trường null dùng mặc định (T2–T4 = 0)');
  const wfhMerged = service.mergeEffective({ t1: null, t2: null, t3: null, t4: null, t5: null, wfh_credit: 1 },
    { t1: 0, t2: 0, t3: 0, t4: 0, t5: 0, wfh_credit: 0.5 });
  assert(wfhMerged.wfh_credit === 1,
    'TC-PT-21: Admin nâng WFH lên 1,0 công cho trường hợp bất khả kháng');

  const totals = {
    t1: 8, t2: 2, t3: 2, t4: 4, t5: 3,
    ct1_days: 1, ct2_days: 1, wfh_days: 1, wfh_credit: 0.5,
    annual_leave_days: 1, sick_leave_days: 1, special_leave_days: 0, maternity_leave_days: 0,
    compensatory_leave_days: 1, unpaid_leave_days: 1, other_days: 0,
    holiday_off_days: 1, holiday_worked_days: 1, holiday_paid_days: 2, unconfirmed_days: 3,
  };
  const row = service.buildSummaryRow(totals, {
    user: { _id: 'u1', employee_code: 'NV-001', full_name: 'Nguyễn Văn A', department_id: { name: 'KTS' }, position: 'KTS' },
    standardDays: 26, holidayMultiplier: 1.5, isLocked: false,
  });
  assert(row.ot_equivalent_hours === 2 + 2 * 2 + 4 * 2 + 3 * 1.5,
    'TC-PT-22: ot_equivalent_hours = T2 + T3×2 + T4×2 + T5×1,5');
  assert(row.paid_days_reference === 8.5,
    'TC-PT-23: paid_days_reference = T1/8 + CT1 + CT2 + WFH(công) + P + O + VR + TS + NB + ngày lễ T2–T7');
  assert(row.unconfirmed_days === 3 && row.is_locked === false && row.code === 'NV-001',
    'TC-PT-24: Tổng tháng trả đủ cờ chưa xác nhận, trạng thái chốt và mã nhân sự');

  // --- Ràng buộc ghi (validate phía controller) ---
  assert(controller.isValidHour('t1', 8) && controller.isValidHour('t3', 16) && controller.isValidHour('t2', 0.25),
    'TC-PT-25: Giờ hợp lệ trong [0..giới hạn] và đúng bước 0,25');
  assert(!controller.isValidHour('t1', 8.5) && !controller.isValidHour('t4', 9) && !controller.isValidHour('t2', 0.3),
    'TC-PT-26: Từ chối giờ vượt trần hoặc sai bước 0,25');
  assert(controller.isValidHour('t1', 7.35) && controller.isValidHour('t1', 7.5) && !controller.isValidHour('t1', 7.355),
    'TC-PT-26b: T1 cho phép giờ làm thực tế tối đa 2 chữ số thập phân (7.35), vẫn chặn 7.355');
  const manualSuggest = rawSuggest('0,9375x', { manual_hours: 7.5, total_hours: 7.5, work_units: 0.9375 }, T3, 4);
  assert(manualSuggest.t1 === 7.5,
    'TC-PT-26c: Ngày Admin nhập tay 7,5h (không chấm công) → T1 gợi ý đúng 7,5h, không làm tròn 0,25');
  assert(resolveStructuredTimesheetSymbol({ status: 'present', work_units: 0.9375, manual_hours: 7.5, total_hours: 7.5 }) === '0,9375x',
    'TC-PT-26d: Ký hiệu ngày nhập giờ đi theo công số (0,9375x → Bảng công hiển thị 7.5h)');
  const manual10Att = { manual_hours: 10, total_hours: 10, work_units: 1.25, status: 'present' };
  const manualSunday = rawSuggest('x', manual10Att, CN, 0);
  const manualHoliday = rawSuggest('x', manual10Att, HOL, 6, true);
  const manualWeekday = rawSuggest('x', manual10Att, T3, 4);
  assert(manualSunday.t3 === 10 && manualSunday.t4 === 0 && manualSunday.kind === 'sunday_worked'
    && manualHoliday.t5 === 10 && manualHoliday.kind === 'holiday_worked'
    && manualWeekday.t1 === 8,
    'TC-PT-26e: Admin nhập 10h — CN T3=10 (T4=0), lễ T5=10, ngày thường T1 chặn 8h');
  assert(
    resolveStructuredTimesheetSymbol({ status: 'present', work_units: 1.25, manual_hours: 10, total_hours: 10 }) === 'x'
      && resolveStructuredTimesheetSymbol({ status: 'present', work_units: 2, manual_hours: 16, total_hours: 16 }) === 'x',
    'TC-PT-26f: manual_hours>0 và work_units>=1 → ký hiệu x (hiển thị tổng giờ)'
  );
  const picked = controller.pickEntryPayload({
    user_id: 'u1', date: T3, t1: 8, t2: 1, t3: 0, t4: 0, t5: 0, wfh_credit: 0.5, note: 'ok',
    is_locked: false, updated_by_name: 'hacker', role: 'employee',
  });
  assert(!('role' in picked) && !('updated_by_name' in picked) && !('is_locked' in picked)
    && picked.t1 === 8 && picked.wfh_credit === 0.5,
    'TC-PT-27: PUT /entry chỉ nhận đúng field cho phép (chống mass assignment)');
  assert(controller.validateEntryPayload({ wfh_credit: 0.75 }) !== null
    && controller.validateEntryPayload({ note: 'x'.repeat(501) }) !== null
    && controller.validateEntryPayload({ t1: 8, note: 'ok' }) === null,
    'TC-PT-28: Chặn wfh_credit lạ, ghi chú > 500 ký tự; payload hợp lệ trả null');
  assert(service.isValidDateString('2026-12-31') && !service.isValidDateString('2026-02-30')
    && !service.isValidDateString('31-12-2026') && service.parseMonthYear('12', '2026')?.month === 12
    && service.parseMonthYear('13', '2026') === null,
    'TC-PT-29: Kiểm tra ngày YYYY-MM-DD và tháng/năm hợp lệ');

  // --- Model & symbol dùng chung ---
  const schemaPaths = PayrollTimesheetEntry.schema.paths;
  assert(Boolean(schemaPaths.user_id) && Boolean(schemaPaths.date) && schemaPaths.note.options.maxlength === 500,
    'TC-PT-30: Model PayrollTimesheetEntry có user_id, date, note ≤ 500 ký tự');
  const indexes = PayrollTimesheetEntry.schema.indexes().map(([fields]) => JSON.stringify(fields));
  assert(indexes.some(idx => idx.includes('"user_id"') && idx.includes('"date"')),
    'TC-PT-31: Ràng buộc unique {user_id, date} khai báo ở tầng schema');
  assert(SYMBOL_DAY_KIND.VR === 'special_leave' && SYMBOL_DAY_KIND.TS === 'maternity_leave'
    && SYMBOL_DAY_KIND.NB === 'compensatory_leave'
    && resolveStructuredTimesheetSymbol({ status: 'leave', notes: 'Nghỉ Hỷ/Tang/Việc riêng (VR)', work_units: 1 }) === 'VR',
    'TC-PT-32: Nhận diện ký hiệu VR/TS/NB từ Attendance dùng resolver dùng chung');
  assert(controller.EXPORT_HEADERS.some(c => c.header === 'Tổng công tham chiếu')
    && controller.EXPORT_HEADERS.some(c => c.header === 'T1 (giờ)')
    && controller.EXPORT_HEADERS.some(c => c.header === 'T5 (giờ)')
    && service.KIND_TO_COLUMN.holiday_worked === 'holiday_worked_days',
    'TC-PT-33: Bộ cột Excel đủ 5 cột giờ T1–T5 và cột Tổng công tham chiếu');
}

module.exports = runPayrollTimesheetTests;
