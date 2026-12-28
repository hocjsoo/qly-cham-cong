// utils/timesheetSymbol.js — Ký hiệu ngày công dùng chung (Bảng công, Xuất Excel, Chốt công T1–T5)
// Nguồn duy nhất cho việc đọc ký hiệu từ bản ghi Attendance. Trước đây logic này bị nhân đôi
// trong timesheetLockController và exportController.

const HOLIDAY_WORK_MULTIPLIERS = new Set([1.5, 1.75, 2, 3]);

const formatWorkUnitSymbol = workUnits => {
  const normalized = Number(workUnits);
  if (normalized === 1.5) return '1,5x';
  if (normalized === 1.75) return '1,75x';
  if (normalized === 2) return '2x';
  if (normalized === 3) return '3x';
  return null;
};

// Resolve structured attendance fields before falling back to legacy free-text notes.
// This prevents stale notes (for example an old WFH reason) from overriding a later
// Admin-approved status/work_units value.
const resolveStructuredTimesheetSymbol = (attendance, isHoliday = false) => {
  if (!attendance) return isHoliday ? 'L' : '';

  const workUnits = Number(attendance.work_units);
  const notes = String(attendance.notes || '').toUpperCase();
  const hasRecordedWork = Boolean(attendance.check_in_time) || attendance.status === 'present';
  const multiplierSymbol = HOLIDAY_WORK_MULTIPLIERS.has(workUnits)
    ? formatWorkUnitSymbol(workUnits)
    : null;

  // Admin nhập số giờ làm thực tế: biểu diễn dạng công theo giờ (matrix đổi ra 'Xh'
  // từ total_hours), không để multiplier/check_in_type (CT1/CT2/WFH) che mất số giờ đã nhập.
  if (attendance.manual_hours !== null && attendance.manual_hours !== undefined
    && Number(attendance.manual_hours) > 0) {
    if (Number.isFinite(workUnits) && workUnits >= 1) return 'x';
    if (Number.isFinite(workUnits) && workUnits > 0 && workUnits < 1) {
      return `${workUnits.toFixed(4).replace(/0+$/, '').replace(/\.$/, '').replace('.', ',')}x`;
    }
  }

  if (multiplierSymbol && (attendance.status !== 'holiday' || hasRecordedWork)) return multiplierSymbol;
  if (attendance.status === 'holiday') return 'L';
  if (attendance.status === 'leave') {
    if (notes.includes('KHÔNG LƯƠNG') || notes.includes('(KL)') || notes.includes('[KL]')) return 'KL';
    if (notes.includes('NGHỈ ỐM') || notes.includes('(O)') || notes.includes('[O]')) return 'O';
    // Quy chế ET-HR-2027 (Đ.10, Đ.13): nghỉ riêng có lương, thai sản, đổi ca/nghỉ bù — không trừ phép năm
    if (notes.includes('(VR)') || notes.includes('[VR]')) return 'VR';
    if (notes.includes('(TS)') || notes.includes('[TS]')) return 'TS';
    if (notes.includes('(NB)') || notes.includes('[NB]')) return 'NB';
    return 'P';
  }
  if (attendance.status === 'half_day' || workUnits === 0.5) return '0,5x';
  if (attendance.check_in_type === 'client') return 'CT2';
  if (attendance.check_in_type === 'site') return 'CT1';
  if (attendance.check_in_type === 'wfh') return 'WFH';
  // [NEW 20/10/2026] Công trừ động theo phút thiếu: 0.75 -> '0,75x'; 0.875 -> '0,875x'...
  if (Number.isFinite(workUnits) && workUnits > 0 && workUnits < 1) {
    return `${workUnits.toFixed(4).replace(/0+$/, '').replace(/\.$/, '').replace('.', ',')}x`;
  }
  if (workUnits === 1) return 'x';
  return null;
};

// Fallback cho dòng cũ chỉ mã loại trong notes (structured symbol trả về null)
const resolveLegacyNotesSymbol = (attendance, notes) => {
  const upperNotes = String(notes || '').toUpperCase();
  if (upperNotes.includes('CT2') || upperNotes.includes('NƯỚC NGOÀI') || upperNotes.includes('[CT2]')) return 'CT2';
  if (upperNotes.includes('CT1') || upperNotes.includes('TRONG NƯỚC') || upperNotes.includes('[CT1]')) return 'CT1';
  if (upperNotes.includes('NGHỈ ỐM') || upperNotes.includes('(O)') || upperNotes.includes('[O]')) return 'O';
  // Quy chế ET-HR-2027: ký hiệu riêng của đơn mới phải được xét TRƯỚC nhánh "P" mặc định
  if (upperNotes.includes('(VR)') || upperNotes.includes('[VR]')) return 'VR';
  if (upperNotes.includes('(TS)') || upperNotes.includes('[TS]')) return 'TS';
  if (upperNotes.includes('(NB)') || upperNotes.includes('[NB]')) return 'NB';
  if (upperNotes.includes('NGHỈ PHÉP') || upperNotes.includes('(P)') || upperNotes.includes('[P]')) return 'P';
  if (upperNotes.includes('KHÔNG LƯƠNG') || upperNotes.includes('(KL)') || upperNotes.includes('[KL]')) return 'KL';
  if (upperNotes.includes('(K)') || upperNotes.includes('KHÁC') || upperNotes.includes('[K]')) return 'K';
  if (upperNotes.includes('NGHỈ LỄ') || upperNotes.includes('(L)') || upperNotes.includes('[L]')) return 'L';
  if (upperNotes.includes('WFH') || upperNotes.includes('[WFH]')) return 'WFH';
  if (upperNotes.includes('[0,75X]') || upperNotes.includes('[0.75X]') || upperNotes.includes('0,75X') || upperNotes.includes('0.75X')) return '0,75x';
  if (upperNotes.includes('[0,5X]') || upperNotes.includes('[0.5X]') || upperNotes.includes('0,5X') || upperNotes.includes('0.5X')) return '0,5x';
  return null;
};

// Resolver ký hiệu DUY NHẤT cho mọi bề mặt hiển thị (Bảng công, Excel, chốt T1-T5):
// structured -> legacy notes -> dấu ngoặc [0,75X]/[0,5X] -> [X]/ngưỡng total_hours.
const resolveTimesheetSymbol = (attendance, isHoliday = false) => {
  if (!attendance) return isHoliday ? 'L' : '';
  const structured = resolveStructuredTimesheetSymbol(attendance, isHoliday);
  if (structured !== null) return structured;
  const legacy = resolveLegacyNotesSymbol(attendance, attendance.notes);
  if (legacy) return legacy;
  const notes = String(attendance.notes || '').toUpperCase();
  const totalHours = Number(attendance.total_hours) || 0;
  if (notes.includes('[0,75X]') || notes.includes('[0.75X]')) return '0,75x';
  if (notes.includes('[0,5X]') || notes.includes('[0.5X]')) return '0,5x';
  if (notes.includes('[X]') || totalHours >= 7.5) return 'x';
  if (totalHours >= 5.5) return '0,75x';
  if (totalHours > 0) return '0,5x';
  return '';
};

// Nhãn tiếng Việt của ký hiệu (dùng cho chú giải & export)
const TIMESHEET_SYMBOL_LABELS = {
  x: 'Làm việc đủ công',
  CT1: 'Công tác trong nước (CT1)',
  CT2: 'Công tác nước ngoài (CT2)',
  WFH: 'Work from home (WFH)',
  P: 'Nghỉ phép năm (P)',
  O: 'Nghỉ ốm (O)',
  KL: 'Nghỉ không lương (KL)',
  VR: 'Nghỉ Hỷ/Tang/Việc riêng (VR)',
  TS: 'Thai sản/Khám thai/Dưỡng sức (TS)',
  NB: 'Đổi ca/Nghỉ bù (NB)',
  K: 'Khác (K)',
  L: 'Nghỉ lễ (L)',
};

// Nhóm nghiệp vụ của ký hiệu — dùng để xếp ngày khi chốt công T1–T5
const SYMBOL_DAY_KIND = {
  CT1: 'ct1',
  CT2: 'ct2',
  WFH: 'wfh',
  P: 'annual_leave',
  O: 'sick_leave',
  KL: 'unpaid_leave',
  VR: 'special_leave',
  TS: 'maternity_leave',
  NB: 'compensatory_leave',
  K: 'other_leave',
  L: 'holiday_off',
};

module.exports = {
  HOLIDAY_WORK_MULTIPLIERS,
  formatWorkUnitSymbol,
  resolveStructuredTimesheetSymbol,
  resolveLegacyNotesSymbol,
  resolveTimesheetSymbol,
  TIMESHEET_SYMBOL_LABELS,
  SYMBOL_DAY_KIND,
};
