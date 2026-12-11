// controllers/correctionController.js - Xử lý đính chính giờ chấm công
const Correction = require('../models/Correction');
const Attendance = require('../models/Attendance');
const User = require('../models/User');
const SystemSetting = require('../models/SystemSetting');
const Holiday = require('../models/Holiday');
const { logAction } = require('../utils/auditLogger');
const {
  isLeaderRole,
  isEmployeeRole,
  buildLeaderUserScope,
  canManageUserId,
} = require('../utils/roleScope');
const { calculateDerivedAttendance, calculateLateTier } = require('../utils/attendanceCalculations');
const { withTimesheetTransaction } = require('../services/requestWorkflowService');

// POST /api/corrections - Tạo yêu cầu đính chính
const createCorrection = async (req, res) => {
  const { date, field, proposed_check_in, proposed_check_out, reason } = req.body;

  if (!date || !field || !reason) {
    return res.status(400).json({ error: 'Ngày, trường cần sửa và lý do là bắt buộc.' });
  }

  // BE2-2: field dạng chuỗi phải là string thật; giờ đề xuất phải parse được và ra >= vào
  if (typeof date !== 'string' || typeof field !== 'string' || typeof reason !== 'string') {
    return res.status(400).json({ error: 'Ngày, trường cần sửa và lý do phải là chuỗi hợp lệ.' });
  }
  const proposedIn = proposed_check_in ? new Date(proposed_check_in) : null;
  const proposedOut = proposed_check_out ? new Date(proposed_check_out) : null;
  if ((proposed_check_in && isNaN(proposedIn.getTime())) || (proposed_check_out && isNaN(proposedOut.getTime()))) {
    return res.status(400).json({ error: 'Thời gian đề xuất không hợp lệ.' });
  }
  if (proposedIn && proposedOut && proposedOut < proposedIn) {
    return res.status(400).json({ error: 'Giờ ra đề xuất phải sau hoặc bằng giờ vào đề xuất.' });
  }

  try {
    // Tìm bản ghi chấm công ngày đó nếu có
    const att = await Attendance.findOne({ user_id: req.user._id, date });

    const correction = await Correction.create({
      user_id: req.user._id,
      attendance_id: att ? att._id : null,
      date,
      field,
      original_check_in: att ? att.check_in_time : null,
      original_check_out: att ? att.check_out_time : null,
      proposed_check_in: proposedIn,
      proposed_check_out: proposedOut,
      reason: reason.trim(),
    });

    res.status(201).json({
      message: 'Đã gửi yêu cầu đính chính giờ chấm công ⏳',
      correction,
    });
  } catch (error) {
    console.error('CreateCorrection error:', error);
    res.status(500).json({ error: 'Lỗi tạo yêu cầu đính chính.' });
  }
};

// GET /api/corrections - Lấy danh sách đính chính (User xem của mình, Admin/Manager xem tất cả)
const getCorrections = async (req, res) => {
  try {
    let query = {};

    if (isEmployeeRole(req.user)) {
      query.user_id = req.user._id;
    } else if (isLeaderRole(req.user)) {
      const teamUserIds = await User.find(
        buildLeaderUserScope(req.user, { includeSelf: true })
      ).distinct('_id');
      query.user_id = { $in: teamUserIds };
    }

    const corrections = await Correction.find(query)
      .populate('user_id', 'full_name email department_id')
      .populate('reviewed_by', 'full_name')
      .sort({ created_at: -1 });

    res.json(corrections);
  } catch (error) {
    console.error('GetCorrections error:', error);
    res.status(500).json({ error: 'Lỗi lấy danh sách đính chính.' });
  }
};

// PUT /api/corrections/:id/approve - Admin/Manager duyệt đính chính
const approveCorrection = async (req, res) => {
  const { id } = req.params;
  const { reviewer_note } = req.body;

  // BE2-2 residual: reviewer_note lưu vào đính chính phải là string; object -> 400
  if (reviewer_note != null && typeof reviewer_note !== 'string') {
    return res.status(400).json({ error: 'Ghi chú duyệt đính chính không hợp lệ.' });
  }

  try {
    const corr = await Correction.findOne({ _id: id, status: 'pending' });
    if (!corr) {
      return res.status(404).json({ error: 'Không tìm thấy yêu cầu hoặc đã được xử lý.' });
    }

    if (isLeaderRole(req.user) && !(await canManageUserId(req.user, corr.user_id))) {
      return res.status(403).json({ error: 'Bạn chỉ được duyệt đính chính của nhân sự thuộc nhóm mình quản lý.' });
    }

    // Đọc mốc ca từ SystemSetting đúng pattern checkout (attendanceController):
    // thiếu doc/field -> fallback mặc định quy chế hiện tại.
    let settingsQuery = SystemSetting.findOne({ key: 'global' });
    if (settingsQuery && typeof settingsQuery.select === 'function') {
      settingsQuery = settingsQuery.select('work_start_time work_end_time ot_start_time work_hours_per_day lunch_break_start lunch_break_end');
    }
    if (settingsQuery && typeof settingsQuery.lean === 'function') settingsQuery = settingsQuery.lean();
    const settings = await settingsQuery;

    // Khóa tháng -> 403; duyệt nguyên tử pending->approved + sửa Attendance cùng transaction.
    // Tổng giờ dùng calculateAttendanceMetrics với mốc ca từ settings, không tính thô.
    let approvedCorr = null;
    let att = null;
    let newIn = null;
    let newOut = null;
    await withTimesheetTransaction({
      dates: [corr.date],
      userIds: [corr.user_id],
      fn: async (session) => {
        const updateOpts = { new: true, ...(session ? { session } : {}) };
        approvedCorr = await Correction.findOneAndUpdate(
          { _id: id, status: 'pending' },
          {
            $set: {
              status: 'approved',
              reviewed_by: req.user._id,
              reviewed_at: new Date(),
              reviewer_note: reviewer_note || 'Đã chấp nhận đính chính ✅',
            },
          },
          updateOpts
        );
        if (!approvedCorr) {
          const notFound = new Error('Không tìm thấy yêu cầu hoặc đã được xử lý.');
          notFound.statusCode = 404;
          throw notFound;
        }

        let attQuery = Attendance.findOne({ user_id: corr.user_id, date: corr.date });
        if (session && attQuery && typeof attQuery.session === 'function') attQuery = attQuery.session(session);
        att = await attQuery;

        newIn = corr.proposed_check_in || (att ? att.check_in_time : null);
        newOut = corr.proposed_check_out || (att ? att.check_out_time : null);
        // BE2-2: giờ ra sau khi đính chính không được trước giờ vào -> 400 (rollback tx)
        if (newIn && newOut && new Date(newOut) < new Date(newIn)) {
          const invalidRange = new Error('Giờ ra đính chính phải sau hoặc bằng giờ vào đính chính.');
          invalidRange.statusCode = 400;
          throw invalidRange;
        }

        // Mọi trường suy diễn tính lại MỘT chỗ (calculateDerivedAttendance) với
        // mốc ca tại thời điểm chốt ca nếu có snapshot (OP-13), không thì settings.
        const effectiveSettings = att?.shift_snapshot || settings;
        let holidayQuery = Holiday.findOne({
          $or: [
            { date: corr.date },
            { date: { $lte: corr.date }, end_date: { $gte: corr.date } },
          ],
        });
        if (holidayQuery && typeof holidayQuery.select === 'function') holidayQuery = holidayQuery.select('work_multiplier');
        if (holidayQuery && typeof holidayQuery.lean === 'function') holidayQuery = holidayQuery.lean();
        const activeHoliday = await holidayQuery;
        const derived = calculateDerivedAttendance({
          checkInTime: newIn,
          checkOutTime: newOut,
          checkInType: att?.check_in_type || 'office',
          notes: att?.notes || '',
          settings: effectiveSettings,
          holidayMultiplier: activeHoliday?.work_multiplier,
          isHoliday: Boolean(activeHoliday),
        });
        const late = newIn
          ? calculateLateTier(newIn, effectiveSettings?.work_start_time || '09:00')
          : null;
        const totalHours = derived.totalHours;

        if (!att) {
          const payload = {
            user_id: corr.user_id,
            date: corr.date,
            check_in_time: newIn,
            check_out_time: newOut,
            check_in_type: 'office',
            total_hours: totalHours,
            is_early_leave: derived.isEarlyLeave,
            early_minutes: derived.earlyMinutes,
            is_overnight: derived.isOvernight,
            work_units: derived.workUnits !== null ? derived.workUnits : 1.0,
            ot_hours: derived.ot_hours,
            ot_hours_proposed: derived.ot_hours_proposed,
            ot_status: derived.ot_status,
            is_late: late ? late.is_late : false,
            late_minutes: late ? late.late_minutes : 0,
            late_tier: late ? late.late_tier : 'on_time',
            shift_snapshot: derived.snapshot,
            notes: `Đính chính bởi Admin: ${corr.reason}`,
          };
          const created = await Attendance.create([payload], session ? { session } : undefined);
          att = Array.isArray(created) ? created[0] : created;
        } else {
          if (newIn) att.check_in_time = newIn;
          if (newOut) att.check_out_time = newOut;
          att.total_hours = totalHours;
          // Chỉ chốt OT/work_units khi ca có giờ ra (semantics checkout); ca đang mở
          // giữ nguyên các trường này như trước.
          if (newOut) {
            att.is_early_leave = derived.isEarlyLeave;
            att.early_minutes = derived.earlyMinutes;
            att.is_overnight = derived.isOvernight;
            if (derived.workUnits !== null) att.work_units = derived.workUnits;
            att.ot_hours = derived.ot_hours;
            att.ot_hours_proposed = derived.ot_hours_proposed;
            att.ot_status = derived.ot_status;
            if (!att.shift_snapshot) att.shift_snapshot = derived.snapshot;
          }
          if (late) {
            att.is_late = late.is_late;
            att.late_minutes = late.late_minutes;
            att.late_tier = late.late_tier;
          }
          att.notes = `${att.notes || ''} | Đính chính: ${corr.reason}`.trim();
          await att.save(session ? { session } : undefined);
        }
      },
    });
    const corrOut = approvedCorr;

    // Ghi Audit Log
    logAction({
      performed_by: req.user._id,
      action: 'CORRECTION_APPROVED',
      target_model: 'Correction',
      target_id: corr._id,
      description: `Duyệt đính chính giờ ngày ${corr.date}`,
      new_values: { proposed_check_in: newIn, proposed_check_out: newOut },
      req,
    });

    res.json({ message: 'Đã duyệt và cập nhật giờ chấm công thành công ✅', correction: corrOut, attendance: att });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('ApproveCorrection error:', error);
    res.status(500).json({ error: 'Lỗi duyệt đính chính.' });
  }
};

// PUT /api/corrections/:id/reject - Admin/Manager từ chối đính chính
const rejectCorrection = async (req, res) => {
  const { id } = req.params;
  const { reviewer_note } = req.body;

  // BE2-2/F1: reviewer_note phải là string; object -> 400 trước khi .trim() (ngoài try)
  if (typeof reviewer_note !== 'string' || !reviewer_note.trim()) {
    return res.status(400).json({ error: 'Lý do từ chối là bắt buộc.' });
  }

  try {
    const corr = await Correction.findOne({ _id: id, status: 'pending' });
    if (!corr) {
      return res.status(404).json({ error: 'Không tìm thấy yêu cầu hoặc đã được xử lý.' });
    }

    if (isLeaderRole(req.user) && !(await canManageUserId(req.user, corr.user_id))) {
      return res.status(403).json({ error: 'Bạn chỉ được từ chối đính chính của nhân sự thuộc nhóm mình quản lý.' });
    }

    corr.status = 'rejected';
    corr.reviewed_by = req.user._id;
    corr.reviewed_at = new Date();
    corr.reviewer_note = reviewer_note.trim();
    await corr.save();

    // Ghi Audit Log
    logAction({
      performed_by: req.user._id,
      action: 'CORRECTION_REJECTED',
      target_model: 'Correction',
      target_id: corr._id,
      description: `Từ chối đính chính ngày ${corr.date}: ${reviewer_note}`,
      req,
    });

    res.json({ message: 'Đã từ chối yêu cầu đính chính ❌', correction: corr });
  } catch (error) {
    console.error('RejectCorrection error:', error);
    res.status(500).json({ error: 'Lỗi từ chối đính chính.' });
  }
};

module.exports = { createCorrection, getCorrections, approveCorrection, rejectCorrection };
