// tests/unit/engineGolden.test.js
// Golden characterization (task-6 / BE2-3): ghi lại output HIỆN TẠI của 3 engine
// tính giờ (attendanceCalculations, payrollHours, symbol resolvers) TRƯỚC khi
// hợp nhất lõi. Mọi case giờ phải giữ nguyên sau refactor; chỉ các case ký hiệu
// đánh dấu TC-G5U được chủ ý đổi về canonical (payroll structured guard) khi merge.

const ac = require('../../src/utils/attendanceCalculations');
const ph = require('../../src/utils/payrollHours');
const svc = require('../../src/services/payrollTimesheetService');
const exportController = require('../../src/controllers/exportController');
const { resolveTimesheetSymbol } = require('../../src/utils/timesheetSymbol');

const T = s => `2026-12-07T${s}+07:00`; // Thứ 2
const T2 = s => `2026-12-08T${s}+07:00`; // Thứ 3
const SUN = s => `2026-12-06T${s}+07:00`; // Chủ Nhật
const MON = '2026-12-07';
const SUN_DATE = '2026-12-06';
const REG = ph.resolveWindows(null);
const CUSTOM = ph.resolveWindows({
  work_start_time: '08:00', work_end_time: '17:30',
  lunch_break_start: '11:30', lunch_break_end: '13:00',
});

const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function runWU(assert) {
  const cases = [
    ['full 09-18:30', T('09:00:00'), T('18:30:00'), {}, { workedMinutes: 480, missingMinutes: 0, workUnits: 1 }],
    ['late 10:00-18:30', T('10:00:00'), T('18:30:00'), {}, { workedMinutes: 420, missingMinutes: 60, workUnits: 0.875 }],
    ['seconds 09:00:45-12:29:50', T('09:00:45'), T('12:29:50'), {}, { workedMinutes: 209, missingMinutes: 271, workUnits: 0.4354 }],
    ['early+OT 08:00-20:00 clamp khung ca', T('08:00:00'), T('20:00:00'), {}, { workedMinutes: 480, missingMinutes: 0, workUnits: 1 }],
    ['half morning 09-12:30', T('09:00:00'), T('12:30:00'), {}, { workedMinutes: 210, missingMinutes: 270, workUnits: 0.4375 }],
    ['lunch only 12:30-14:00', T('12:30:00'), T('14:00:00'), {}, { workedMinutes: 0, missingMinutes: 480, workUnits: 0 }],
    ['overnight 22:00-02:00+1d', T('22:00:00'), T2('02:00:00'), {}, { workedMinutes: 0, missingMinutes: 480, workUnits: 0 }],
    ['in==out', T('09:00:00'), T('09:00:00'), {}, { workedMinutes: 0, missingMinutes: 480, workUnits: 0 }],
    ['out<in', T('18:30:00'), T('09:00:00'), {}, { workedMinutes: 0, missingMinutes: 480, workUnits: 0 }],
    ['null out', T('09:00:00'), null, {}, { workedMinutes: 0, missingMinutes: 480, workUnits: 0 }],
    ['custom std240 09-13:00', T('09:00:00'), T('13:00:00'), { standardMinutes: 240 }, { workedMinutes: 210, missingMinutes: 30, workUnits: 0.875 }],
    ['custom win 08-17:30/11:30-13:00 att 08-17:30', T('08:00:00'), T('17:30:00'), { workStart: '08:00', lunchStart: '11:30', lunchEnd: '13:00', workEnd: '17:30' }, { workedMinutes: 480, missingMinutes: 0, workUnits: 1 }],
  ];
  cases.forEach(([name, i, o, op, want], idx) => {
    const got = ac.calculateWorkedWorkUnits(i, o, op);
    assert(eq(got, want), `TC-G1.${idx + 1}: workedUnits ${name}`, `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
  });
}

function runNet(assert) {
  const cases = [
    ['full', T('09:00:00'), T('18:30:00'), {}, 8, 90],
    ['full no-deduct', T('09:00:00'), T('18:30:00'), { deductLunch: false }, 9.5, 90],
    ['seconds 09:00:45-12:29:50', T('09:00:45'), T('12:29:50'), {}, 3.5, 0],
    ['in lunch 13:00-18:30', T('13:00:00'), T('18:30:00'), {}, 4.5, 60],
    ['out in lunch 09-13:00', T('09:00:00'), T('13:00:00'), {}, 3.5, 30],
    ['overnight 22-02', T('22:00:00'), T2('02:00:00'), {}, 4, 0],
    ['custom lunch 11:30-13 08-17:30', T('08:00:00'), T('17:30:00'), { lunchStart: '11:30', lunchEnd: '13:00' }, 8, 90],
    ['precision2 full', T('09:00:00'), T('18:30:00'), { precision: 2 }, 8, 90],
    ['in==out', T('09:00:00'), T('09:00:00'), {}, 0, 0],
  ];
  cases.forEach(([name, i, o, op, wantNet, wantLunch], idx) => {
    const net = ac.calculateNetTotalHours(i, o, op);
    const lunch = ac.calculateLunchOverlapMinutes(i, o, op.lunchStart, op.lunchEnd);
    assert(net === wantNet && lunch === wantLunch, `TC-G2.${idx + 1}: net/lunch ${name}`, `got net=${net} lunch=${lunch} want net=${wantNet} lunch=${wantLunch}`);
  });
}

function runMetrics(assert) {
  const cases = [
    ['full', T('09:00:00'), T('18:30:00'), {}, { totalHours: 8, otHours: 0, isEarlyLeave: false, earlyMinutes: 0, isOvernight: false }],
    ['early 09-17:00', T('09:00:00'), T('17:00:00'), {}, { totalHours: 6.5, otHours: 0, isEarlyLeave: true, earlyMinutes: 90, isOvernight: false }],
    ['OT 09-20:30', T('09:00:00'), T('20:30:00'), {}, { totalHours: 10, otHours: 2, isEarlyLeave: false, earlyMinutes: 0, isOvernight: false }],
    ['seconds early 09:00:45-17:00:30', T('09:00:45'), T('17:00:30'), {}, { totalHours: 6.5, otHours: 0, isEarlyLeave: true, earlyMinutes: 90, isOvernight: false }],
    ['overnight 20:00-02:00', T('20:00:00'), T2('02:00:00'), {}, { totalHours: 6, otHours: 6, isEarlyLeave: false, earlyMinutes: 0, isOvernight: true }],
    ['custom end17:30 08-17:00', T('08:00:00'), T('17:00:00'), { workEndTime: '17:30', otStartTime: '17:30' }, { totalHours: 7.5, otHours: 0, isEarlyLeave: true, earlyMinutes: 30, isOvernight: false }],
    ['null out', T('09:00:00'), null, {}, { totalHours: 0, otHours: 0, isEarlyLeave: false, earlyMinutes: 0, isOvernight: true }],
  ];
  cases.forEach(([name, i, o, op, want], idx) => {
    const got = ac.calculateAttendanceMetrics(i, o, op);
    assert(eq(got, want), `TC-G3.${idx + 1}: metrics ${name}`, `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
  });
}

function runSuggest(assert) {
  const A = (checkIn, checkOut) => ({
    check_in_time: checkIn ? new Date(checkIn) : null,
    check_out_time: checkOut ? new Date(checkOut) : null,
  });
  const base = { t1: 0, t2: 0, t3: 0, t4: 0, t5: 0, wfh_credit: 0 };
  const cases = [
    ['normal full Mon', { symbol: 'x', att: A(T('09:00:00'), T('18:30:00')), date: MON, weekday: 1, windows: REG },
      { ...base, t1: 8, kind: 'normal', flags: [] }],
    ['seconds in45 out12:29:50', { symbol: 'x', att: A(T('09:00:45'), T('12:29:50')), date: MON, weekday: 1, windows: REG },
      { ...base, t1: 3.5, kind: 'normal', flags: [] }],
    ['missing punch in-only', { symbol: 'x', att: A(T('09:00:00'), null), date: MON, weekday: 1, windows: REG },
      { ...base, t1: 4, kind: 'normal', flags: ['MISSING_PUNCH'] }],
    ['missing punch out-only', { symbol: 'x', att: A(null, T('18:30:00')), date: MON, weekday: 1, windows: REG },
      { ...base, t1: 4, kind: 'no_data', flags: ['NO_DATA'] }],
    ['no att weekday', { symbol: '', att: null, date: MON, weekday: 1, windows: REG },
      { ...base, kind: 'no_data', flags: ['NO_DATA'] }],
    ['WFH with att', { symbol: 'WFH', att: A(T('09:00:00'), T('18:30:00')), date: MON, weekday: 1, windows: REG },
      { ...base, wfh_credit: 0.5, kind: 'wfh', flags: [] }],
    ['P leave with att times', { symbol: 'P', att: A(T('09:00:00'), T('18:30:00')), date: MON, weekday: 1, windows: REG },
      { ...base, kind: 'annual_leave', flags: [] }],
    ['Sunday worked', { symbol: 'x', att: A(SUN('09:00:00'), SUN('18:30:00')), date: SUN_DATE, weekday: 0, windows: REG },
      { ...base, t3: 8, kind: 'sunday_worked', flags: [] }],
    ['Sunday no att', { symbol: '', att: null, date: SUN_DATE, weekday: 0, windows: REG },
      { ...base, kind: 'sunday', flags: ['NO_DATA'] }],
    ['holiday no work (symbol L)', { symbol: 'L', att: null, date: MON, weekday: 1, isHoliday: true, windows: REG },
      { ...base, kind: 'holiday_off', flags: ['NO_DATA'] }],
    ['holiday worked 09-18:30 (symbol 2x)', { symbol: '2x', att: A(T('09:00:00'), T('18:30:00')), date: MON, weekday: 1, isHoliday: true, windows: REG },
      { ...base, t5: 8, kind: 'holiday_worked', flags: [] }],
    ['holiday worked 09-23:00 (symbol 2x)', { symbol: '2x', att: A(T('09:00:00'), T('23:00:00')), date: MON, weekday: 1, isHoliday: true, windows: REG },
      { ...base, t5: 11.5, kind: 'holiday_worked', flags: [] }],
    ['OT evening 09-20:30', { symbol: 'x', att: A(T('09:00:00'), T('20:30:00')), date: MON, weekday: 1, windows: REG },
      { ...base, t1: 8, t2: 1.5, kind: 'normal', flags: [] }],
    ['night overnight 09:00-02:00+1d', { symbol: 'x', att: A(T('09:00:00'), T2('02:00:00')), date: MON, weekday: 1, windows: REG },
      { ...base, t1: 8, t2: 2, t4: 2, kind: 'normal', flags: [] }],
    ['night shift 20:00-02:00+1d', { symbol: 'x', att: A(T('20:00:00'), T2('02:00:00')), date: MON, weekday: 1, windows: REG },
      { ...base, t2: 1, t4: 2, kind: 'normal', flags: [] }],
    ['custom windows att 08-17:30', { symbol: 'x', att: A(T('08:00:00'), T('17:30:00')), date: MON, weekday: 1, windows: CUSTOM },
      { ...base, t1: 8, kind: 'normal', flags: [] }],
    ['same att under REG windows (drift)', { symbol: 'x', att: A(T('08:00:00'), T('17:30:00')), date: MON, weekday: 1, windows: REG },
      { ...base, t1: 7, kind: 'normal', flags: [] }],
    ['in==out', { symbol: 'x', att: A(T('09:00:00'), T('09:00:00')), date: MON, weekday: 1, windows: REG },
      { ...base, kind: 'normal', flags: [] }],
  ];
  cases.forEach(([name, params, want], idx) => {
    const got = ph.suggestDayHours(params);
    assert(eq(got, want), `TC-G4.${idx + 1}: suggestDayHours ${name}`, `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
  });
}

function runSymbols(assert) {
  // [name, att, isHoliday, canonical(payroll), exportHiệnTại]
  const cases = [
    ['null att hol=true', null, true, 'L', ''], // export không biết isHoliday -> '' (giữ nguyên)
    ['null att hol=false', null, false, '', ''],
    ['full wu1 in', { work_units: 1, check_in_time: T('09:00:00'), total_hours: 8 }, false, 'x', 'x'],
    ['wu0.75', { work_units: 0.75, check_in_time: T('09:00:00'), total_hours: 6 }, false, '0,75x', '0,75x'],
    ['wu0.5', { work_units: 0.5, check_in_time: T('09:00:00'), total_hours: 4 }, false, '0,5x', '0,5x'],
    ['wu2 holiday no work', { status: 'holiday', work_units: 2 }, true, 'L', 'L'], // TC-G5U: export cũ '2x' -> canonical 'L'
    ['wu2 holiday worked', { status: 'holiday', work_units: 2, check_in_time: T('09:00:00'), total_hours: 8 }, true, '2x', '2x'],
    ['wu1 holiday worked', { status: 'holiday', work_units: 1, check_in_time: T('09:00:00'), total_hours: 8 }, true, 'L', 'L'],
    ['holiday status no wu', { status: 'holiday' }, true, 'L', 'L'],
    ['leave P', { status: 'leave', notes: 'Nghỉ phép năm' }, false, 'P', 'P'],
    ['leave KL', { status: 'leave', notes: 'KHÔNG LƯƠNG' }, false, 'KL', 'KL'],
    ['leave O', { status: 'leave', notes: 'NGHỈ ỐM' }, false, 'O', 'O'],
    ['leave VR', { status: 'leave', notes: '(VR) việc riêng' }, false, 'VR', 'VR'],
    ['half_day', { status: 'half_day', work_units: 0.5 }, false, '0,5x', '0,5x'],
    ['site', { check_in_type: 'site', work_units: 1 }, false, 'CT1', 'CT1'],
    ['client', { check_in_type: 'client', work_units: 1 }, false, 'CT2', 'CT2'],
    ['wfh type', { check_in_type: 'wfh', work_units: 1 }, false, 'WFH', 'WFH'],
    ['notes WFH no type th8', { notes: 'Làm WFH hôm nay', total_hours: 8 }, false, 'WFH', 'WFH'], // TC-G5U: export cũ 'x' -> 'WFH'
    ['legacy CT1 notes', { notes: 'Công tác TRONG NƯỚC', total_hours: 2 }, false, 'CT1', 'CT1'],
    ['legacy K notes', { notes: 'KHÁC', total_hours: 0 }, false, 'K', 'K'],
    ['notes [0,5X] wu1', { notes: '[0,5X]', work_units: 1, check_in_time: T('09:00:00'), total_hours: 8 }, false, 'x', 'x'], // TC-G5U: export cũ '0,5x' -> 'x'
    ['notes bare 0,75X th0', { notes: '0,75X', total_hours: 0 }, false, '0,75x', '0,75x'],
    ['notes [0,75X] th0', { notes: '[0.75X]', total_hours: 0 }, false, '0,75x', '0,75x'],
    ['notes [X] th0', { notes: '[X]', total_hours: 0 }, false, 'x', 'x'],
    ['th8 no marks', { total_hours: 8, check_in_time: T('09:00:00') }, false, 'x', 'x'],
    ['th6 no marks', { total_hours: 6, check_in_time: T('09:00:00') }, false, '0,75x', '0,75x'],
    ['th3 no marks', { total_hours: 3, check_in_time: T('09:00:00') }, false, '0,5x', '0,5x'],
    ['th0 no marks', { total_hours: 0, check_in_time: T('09:00:00') }, false, '', ''],
    ['empty obj', {}, false, '', ''],
    ['wu1.5 present', { status: 'present', work_units: 1.5, check_in_time: T('09:00:00') }, false, '1,5x', '1,5x'],
  ];
  const exportSym = exportController.__test.getTimesheetSymbol;
  cases.forEach(([name, att, isHoliday, canonical, exportNow], idx) => {
    const id = idx + 1;
    const payroll = svc.resolveSymbol(att, isHoliday);
    assert(payroll === canonical, `TC-G5.${id}: payroll canonical ${name}`, `got=${JSON.stringify(payroll)} want=${JSON.stringify(canonical)}`);
    if (typeof resolveTimesheetSymbol === 'function') {
      const unified = resolveTimesheetSymbol(att, isHoliday);
      assert(unified === canonical, `TC-G5U.${id}: unified=${canonical} ${name}`, `got=${JSON.stringify(unified)}`);
    }
    const exp = exportSym(att);
    if (exportNow === canonical) {
      assert(exp === canonical, `TC-G5E.${id}: export agreement ${name}`, `got=${JSON.stringify(exp)} want=${JSON.stringify(canonical)}`);
    } else {
      // DIVERGE đã biết: export cũ khác canonical. Sau merge phải bằng canonical.
      assert(exp === exportNow, `TC-G5D.${id}: export diverge (pre-merge) ${name}`, `got=${JSON.stringify(exp)} want=${JSON.stringify(exportNow)}`);
    }
  });
}

function runEngineGoldenTests(assert) {
  console.log('\n🧭 [TEST SUITE: ENGINE GOLDEN — CHARACTERIZATION TRƯỚC MERGE]');
  runWU(assert);
  runNet(assert);
  runMetrics(assert);
  runSuggest(assert);
  runSymbols(assert);
}

module.exports = runEngineGoldenTests;
