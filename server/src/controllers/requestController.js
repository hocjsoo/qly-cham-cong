// controllers/requestController.js - Request Controller với xử lý tác động bảng công & điểm danh
const mongoose = require('mongoose');
const Request = require('../models/Request');
const User = require('../models/User');
const Attendance = require('../models/Attendance');
const Notification = require('../models/Notification');
const TimesheetLock = require('../models/TimesheetLock');
const SystemSetting = require('../models/SystemSetting');
const { calculateOT, calculateAttendanceMetrics, calculateWorkedWorkUnits, DEFAULT_SHIFT_WINDOWS, normalizeHolidayMultiplier } = require('../utils/attendanceCalculations');
const { logAction } = require('../utils/auditLogger');
const { deductLeaveOnApproval, revertLeaveOnUndo } = require('./leaveBalanceController');
const {
  REQUEST_TYPES,
  REQUEST_TYPE_KEYS,
  EXPLANATION_TYPES,
  countWorkingDays,
} = require('../utils/requestTypes');
const {
  isLeaderRole,
  getDepartmentIds,
  buildLeaderUserScope,
  canManageUserId,
} = require('../utils/roleScope');
const { monthRange } = require('../utils/dateRange');
const {
  buildV2ReviewerSpecs,
  buildV2OwnerSubmittedSpec,
  buildV2PostCommitSpec,
} = require('../utils/requestNotifications');

// Danh mục loại đơn chuẩn ở utils/requestTypes.js (16 loại)
const VALID_TYPES = REQUEST_TYPE_KEYS;

const TYPE_LABELS = Object.fromEntries(REQUEST_TYPE_KEYS.map(key => [key, REQUEST_TYPES[key].label]));

const getRequestPagination = query => {
  const enabled = query?.page !== undefined || query?.limit !== undefined;
  const page = Math.max(1, Number.parseInt(query?.page, 10) || 1);
  const limit = Math.min(50, Math.max(10, Number.parseInt(query?.limit, 10) || 20));
  return { enabled, page, limit, skip: (page - 1) * limit };
};

const escapeRegex = value => String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Gửi thông báo có khóa xác định: retry / 2 instance không tạo trùng.
const upsertNotificationSpec = spec => Notification.collection.updateOne(
  { notification_key: spec.notification_key },
  { $setOnInsert: spec },
  { upsert: true }
);

// req.query.month có thể là mảng (?month[]=2026-12 hoặc ?month=2026-12&month=...).
// Chuẩn hóa về string trước khi .slice() để tương đương baseline `^${month}` và không 500.
const normalizeMonthParam = value => {
  if (Array.isArray(value)) value = value.length === 1 ? value[0] : value.join(',');
  return value === undefined || value === null ? '' : String(value);
};

// Cờ cảnh báo thời hạn theo Quy chế ET-HR-2027 — chỉ để nhắc, không chặn duyệt
// (Đ.6: giải trình trong 07 ngày kể từ ngày phát sinh, hoặc đến hết tháng — tùy hạn nào tới trước)
const getVnToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });

const addDaysStr = (dateStr, days) => {
  const d = new Date(dateStr + 'T00:00:00+07:00');
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });
};

const buildRequestDeadlineFlags = request => {
  const type = request?.type;
  const startDate = request?.start_date;
  const flags = { out_of_explanation_window: false, late_notice: false };
  if (!startDate) return flags;

  const today = getVnToday();
  const currentMonth = today.slice(0, 7);
  // Đ.6: quá 07 ngày so với hôm nay, hoặc khác tháng hiện tại → quá hạn giải trình
  if (EXPLANATION_TYPES.includes(type)) {
    flags.out_of_explanation_window = startDate < addDaysStr(today, -7) || startDate.slice(0, 7) !== currentMonth;
  }
  // Đ.8: nghỉ có kế hoạch phải báo trước ít nhất 02 ngày
  if (type === 'annual_leave' || type === 'unpaid_leave') {
    flags.late_notice = startDate < addDaysStr(today, 2);
  }
  return flags;
};

const toRequestListItem = (request, fallbackUser = {}, { includeHeavyFields = false } = {}) => {
  const obj = request?.toObject ? request.toObject() : request;
  const hasAttachment = Boolean(obj?.attachment_url);
  const { attachment_url: _attachmentUrl, snapshot_before: _snapshotBefore, ...safeObj } = obj || {};
  const deadlineFlags = buildRequestDeadlineFlags(obj);
  const reasonCategoryMeta = obj?.reason_category
    ? (REQUEST_TYPES[obj?.type]?.reasonCategories || {})[obj.reason_category]
    : null;
  return {
    ...safeObj,
    ...(includeHeavyFields ? { attachment_url: obj?.attachment_url, snapshot_before: obj?.snapshot_before } : {}),
    id: obj?._id,
    has_attachment: hasAttachment,
    reason_category_label: reasonCategoryMeta?.label || null,
    ...deadlineFlags,
    user_name: obj?.user_id?.full_name || fallbackUser.full_name || 'Nhân viên',
    user_avatar: obj?.user_id?.avatar_url || fallbackUser.avatar_url,
    user_code: obj?.user_id?.employee_code || fallbackUser.employee_code || 'NV',
    email: obj?.user_id?.email || fallbackUser.email,
    phone: obj?.user_id?.phone || fallbackUser.phone,
    position: obj?.user_id?.position || fallbackUser.position || 'Nhân viên',
    department_name: obj?.user_id?.department_id?.name || 'Văn Phòng',
    join_date: obj?.user_id?.join_date || (obj?.user_id?.start_year ? `Năm ${obj.user_id.start_year}` : ''),
    parking_location: obj?.user_id?.parking_location,
    vehicle_info: obj?.user_id?.vehicle_info,
  };
};

const {
  getTopologyStatus,
  getDatesInRange,
  preInitTimesheetLocks,
  guardTimesheetLocksInTx,
  restoreRequestSnapshot,
} = require('../services/requestWorkflowService');

// GET /api/requests
const getMyRequests = async (req, res) => {
  const { status, type, month, search } = req.query;

  try {
    const filter = { user_id: req.user._id };
    if (status) filter.status = status;
    if (type) filter.type = type;
    const qMonth = normalizeMonthParam(month);
    if (/^\d{4}-\d{2}$/.test(qMonth)) filter.start_date = monthRange(qMonth.slice(0, 4), qMonth.slice(5, 7));
    const searchText = String(search || '').trim();
    const matchesOwner = searchText && [req.user.full_name, req.user.employee_code]
      .some(value => String(value || '').toLowerCase().includes(searchText.toLowerCase()));
    if (searchText && !matchesOwner) {
      const regex = new RegExp(escapeRegex(searchText), 'i');
      filter.$or = [{ reason: regex }, { project_name: regex }, { proposed_vehicle_info: regex }];
    }

    const pagination = getRequestPagination(req.query);
    let requestQuery = Request.find(filter)
      .populate({
        path: 'user_id',
        select: 'full_name email phone department_id department_ids avatar_url employee_code position role join_date start_year parking_location vehicle_info employment_status',
        populate: { path: 'department_id', select: 'name' }
      })
      .populate('approved_by', 'full_name')
      .sort({ created_at: -1 });

    if (pagination.enabled) {
      requestQuery = requestQuery.skip(pagination.skip).limit(pagination.limit);
    }

    const [requests, total] = await Promise.all([
      requestQuery,
      pagination.enabled ? Request.countDocuments(filter) : Promise.resolve(0),
    ]);

    const formatted = requests.map(r => toRequestListItem(r, req.user, { includeHeavyFields: !pagination.enabled }));

    if (!pagination.enabled) return res.json(formatted);
    return res.json({
      requests: formatted,
      pagination: {
        page: pagination.page,
        limit: pagination.limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / pagination.limit)),
      },
    });
  } catch (error) {
    console.error('GetMyRequests error:', error);
    res.status(500).json({ error: 'Lỗi lấy danh sách đơn.' });
  }
};

// POST /api/requests
const createRequest = async (req, res) => {
  try {
    const { type, start_date, end_date, start_time, end_time, reason, reason_category, project_id, project_name, attachment_url, proposed_parking_location, proposed_vehicle_info } = req.body;
    const userId = req.user._id;

    const isVehicleUpdate = type === 'vehicle_update';
    const finalReason = (reason && reason.trim())
      ? reason.trim()
      : (isVehicleUpdate ? 'Đăng ký thông tin phương tiện gửi xe' : '');

    if (!type || !start_date || !finalReason) {
      return res.status(400).json({ error: 'Thiếu thông tin: loại đơn, ngày bắt đầu và lý do là bắt buộc.' });
    }

    if (!VALID_TYPES.includes(type)) {
      return res.status(400).json({ error: `Loại đơn không hợp lệ.` });
    }

    if (finalReason.length < 3) {
      return res.status(400).json({ error: 'Lý do giải trình quá ngắn.' });
    }

    // Đơn VR/TS: bắt buộc chọn lý do cụ thể (Quy chế Đ.10)
    const typeMeta = REQUEST_TYPES[type];
    const reasonCategories = typeMeta?.reasonCategories || null;
    let finalReasonCategory = null;
    if (reasonCategories) {
      if (!reason_category || !Object.prototype.hasOwnProperty.call(reasonCategories, reason_category)) {
        return res.status(400).json({ error: `Vui lòng chọn lý do cụ thể cho đơn "${typeMeta.label}".` });
      }
      finalReasonCategory = reason_category;
    }

    // Đơn ca đêm: bắt buộc có giờ bắt đầu & kết thúc (khung 22:00–06:00, có thể qua đêm)
    if (type === 'night_shift') {
      if (!start_time || !end_time) {
        return res.status(400).json({ error: 'Đơn đăng ký ca đêm cần nhập giờ bắt đầu và giờ kết thúc (VD: 22:00 – 06:00).' });
      }
      const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;
      if (!timePattern.test(start_time) || !timePattern.test(end_time)) {
        return res.status(400).json({ error: 'Định dạng giờ không hợp lệ (HH:mm).' });
      }
      if (end_date && end_date <= start_date && end_time >= start_time) {
        return res.status(400).json({ error: 'Ca đêm phải kết thúc sau giờ bắt đầu (giờ kết thúc nhỏ hơn giờ bắt đầu = qua đêm).' });
      }
    }

    // [P1] Cưỡng chế end_date cho đơn forgot_checkout: Nếu truyền ngày hôm sau (+1 ngày) thì nhận, ngược lại cưỡng chế về start_date
    let finalEndDate = start_date;
    if (type === 'forgot_checkout') {
      if (end_date && end_date !== start_date) {
        const startDt = new Date(start_date + 'T00:00:00+07:00');
        const nextDt = new Date(startDt);
        nextDt.setDate(nextDt.getDate() + 1);
        const nextDtStr = nextDt.toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });
        if (end_date === nextDtStr) {
          finalEndDate = end_date;
        } else {
          finalEndDate = start_date;
        }
      }
    } else {
      finalEndDate = end_date || start_date;
    }

    // Kiểm tra trùng đơn ngày này (ngoại trừ vehicle_update có thể gửi nếu chưa duyệt)
    const existing = await Request.findOne({
      user_id: userId,
      type,
      start_date,
      status: 'pending',
    });

    if (existing) {
      return res.status(409).json({ error: `Bạn đang có một yêu cầu "${TYPE_LABELS[type]}" đang chờ Admin phê duyệt.` });
    }

    // Nếu là đơn bổ sung giờ checkout: kiểm tra tiền điều kiện nghiêm ngặt [P1, P2]
    if (type === 'forgot_checkout') {
      const proposedCheckoutTime = end_time || start_time;
      if (!proposedCheckoutTime) {
        return res.status(400).json({ error: 'Vui lòng nhập giờ checkout đề xuất (VD: 18:30).' });
      }

      const [outH, outM] = proposedCheckoutTime.split(':').map(Number);
      if (isNaN(outH) || isNaN(outM) || outH < 0 || outH > 23 || outM < 0 || outM > 59) {
        return res.status(400).json({ error: 'Định dạng giờ checkout đề xuất không hợp lệ (HH:mm).' });
      }

      // 1. Tính toán thời gian VN hiện tại chính xác từng phút [P2]
      const now = new Date();
      const vnTimeStr = now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false });
      const vnDateStr = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });
      const currentVnDateTime = new Date(`${vnDateStr}T${vnTimeStr}+07:00`);

      const proposedCheckoutDateTime = new Date(`${finalEndDate}T${String(outH).padStart(2, '0')}:${String(outM).padStart(2, '0')}:00+07:00`);
      if (isNaN(proposedCheckoutDateTime.getTime())) {
        return res.status(400).json({ error: 'Ngày hoặc giờ checkout đề xuất không hợp lệ.' });
      }

      // 2. Chặn giờ checkout trong tương lai (kể cả trong cùng ngày hôm nay) [P2]
      if (proposedCheckoutDateTime.getTime() > currentVnDateTime.getTime()) {
        return res.status(400).json({
          error: `Giờ checkout đề xuất (${finalEndDate} ${proposedCheckoutTime}) không được vượt quá thời gian hiện tại (${vnDateStr} ${vnTimeStr.substring(0, 5)}).`
        });
      }

      // 3. Kiểm tra Attendance của ngày đó
      const existingAtt = await Attendance.findOne({ user_id: userId, date: start_date });
      if (!existingAtt || !existingAtt.check_in_time) {
        return res.status(400).json({ error: `Ngày ${start_date} chưa có dữ liệu check-in để bổ sung giờ checkout.` });
      }
      if (existingAtt.check_out_time) {
        const formattedOut = new Date(existingAtt.check_out_time).toLocaleTimeString('vi-VN', {
          hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh'
        });
        return res.status(400).json({ error: `Ngày ${start_date} đã có dữ liệu checkout lúc ${formattedOut}. Không cần gửi đơn bổ sung.` });
      }

      // 4. Kiểm tra giờ checkout đề xuất so với giờ check-in thực tế
      const checkInDate = new Date(existingAtt.check_in_time);
      const checkInH = parseInt(checkInDate.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' }), 10);
      const checkInM = parseInt(checkInDate.toLocaleTimeString('en-US', { hour12: false, minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' }), 10);
      const checkInStr = `${String(checkInH).padStart(2, '0')}:${String(checkInM).padStart(2, '0')}`;

      if (proposedCheckoutDateTime.getTime() <= checkInDate.getTime()) {
        return res.status(400).json({
          error: `Giờ checkout đề xuất (${proposedCheckoutTime}) phải sau giờ check-in (${checkInStr}).`
        });
      }

      // 5. Chặn đơn quá hạn 48 giờ sau khi đã xác thực dữ liệu ca và thứ tự giờ hợp lệ
      const diffMs = currentVnDateTime.getTime() - proposedCheckoutDateTime.getTime();
      if (diffMs > 48 * 60 * 60 * 1000) {
        return res.status(400).json({
          error: `Đơn bổ sung checkout chỉ được gửi trong vòng 48 giờ sau ca làm việc. Ngày ${start_date} đã quá hạn, vui lòng liên hệ Admin để xử lý.`
        });
      }
    }

    const request = await Request.create({
      user_id: userId,
      type,
      start_date,
      end_date: finalEndDate,
      start_time: start_time || null,
      end_time: end_time || null,
      reason_category: finalReasonCategory,
      proposed_parking_location: proposed_parking_location || null,
      proposed_vehicle_info: proposed_vehicle_info || null,
      project_id: project_id || null,
      project_name: project_name || null,
      reason: finalReason,
      attachment_url: attachment_url || null,
      notification_synced: false,
    });

    // Cảnh báo nghiệp vụ (không chặn): nghỉ riêng vượt định mức theo Quy chế Đ.10
    const warnings = [];
    if (reasonCategories && finalReasonCategory) {
      const entitlement = Number(reasonCategories[finalReasonCategory].days) || 0;
      const requestedDays = countWorkingDays(start_date, finalEndDate);
      if (entitlement > 0 && requestedDays > entitlement) {
        warnings.push(`Đơn ${typeMeta.label} (${reasonCategories[finalReasonCategory].label}) xin ${requestedDays} ngày làm việc, vượt định mức ${entitlement} ngày theo Quy chế. Cần QL/GĐ xác nhận.`);
      }
    }

    // Gửi thông báo đến Admin và Leader (ngoại trừ forgot_checkout chỉ gửi Admin)
    const employeeDepartmentIds = getDepartmentIds(req.user);
    const leaderRelationships = [];
    if (req.user.manager_id) leaderRelationships.push({ _id: req.user.manager_id });
    if (employeeDepartmentIds.length > 0) {
      leaderRelationships.push(
        { department_ids: { $in: employeeDepartmentIds } },
        { department_id: { $in: employeeDepartmentIds } }
      );
    }

    const reviewerConditions = [{ role: 'admin' }];
    if (type !== 'forgot_checkout' && leaderRelationships.length > 0) {
      reviewerConditions.push({
        role: { $in: ['leader', 'manager'] },
        $or: leaderRelationships,
      });
    }

    const reviewers = await User.find({
      $or: reviewerConditions,
      _id: { $ne: userId }
    });

    // Gửi thông báo có khóa xác định. Nếu 1 thông báo gửi thất bại thì đơn VẪN thành công
    // (201) và notification_synced giữ false để backfill / chiếu in-memory cấp lại khi cần.
    const specs = [
      ...buildV2ReviewerSpecs(request, req.user, reviewers),
      buildV2OwnerSubmittedSpec(request),
    ];
    let allNotificationsSent = true;
    for (const spec of specs) {
      try {
        await upsertNotificationSpec(spec);
      } catch (err) {
        if (err && err.code === 11000) continue;
        allNotificationsSent = false;
        console.error('CreateRequest notification error:', err.message);
      }
    }
    if (allNotificationsSent) {
      await Request.updateOne({ _id: request._id }, { $set: { notification_synced: true } }).catch(() => {});
    }

    res.status(201).json({
      message: `Gửi đơn "${TYPE_LABELS[type]}" thành công! Đang chờ duyệt.`,
      request,
      ...(warnings.length > 0 ? { warnings } : {}),
    });
  } catch (error) {
    console.error('CreateRequest error:', error);
    res.status(500).json({ error: 'Lỗi tạo đơn.' });
  }
};

// GET /api/requests/pending
const getPendingRequests = async (req, res) => {
  try {
    const userRole = req.user.role;
    let filter = {};

    if (userRole === 'admin') {
      filter = {};
    } else if (isLeaderRole(req.user)) {
      filter = buildLeaderUserScope(req.user, { includeSelf: false });
    } else {
      return res.status(403).json({ error: 'Chỉ Admin hoặc Leader mới có quyền xem đơn chờ duyệt.' });
    }

    const targetUsers = await User.find(filter).select('_id full_name employee_code');
    const targetUserIds = targetUsers.map(u => u._id);

    const requestFilter = { user_id: { $in: targetUserIds } };
    if (req.query.status === 'pending') requestFilter.status = 'pending';
    if (req.query.status === 'history') requestFilter.status = { $ne: 'pending' };
    if (req.query.type) requestFilter.type = req.query.type;
    const qMonth = normalizeMonthParam(req.query.month);
    if (/^\d{4}-\d{2}$/.test(qMonth)) {
      requestFilter.start_date = monthRange(qMonth.slice(0, 4), qMonth.slice(5, 7));
    }
    const searchText = String(req.query.search || '').trim();
    if (searchText) {
      const regex = new RegExp(escapeRegex(searchText), 'i');
      const matchingUserIds = targetUsers
        .filter(target => [target.full_name, target.employee_code]
          .some(value => String(value || '').toLowerCase().includes(searchText.toLowerCase())))
        .map(target => target._id);
      requestFilter.$or = [
        { user_id: { $in: matchingUserIds } },
        { reason: regex },
        { project_name: regex },
        { proposed_vehicle_info: regex },
      ];
    }
    const pagination = getRequestPagination(req.query);
    let requestQuery = Request.find(requestFilter)
      .populate({
        path: 'user_id',
        select: 'full_name email phone department_id department_ids avatar_url employee_code position role join_date start_year parking_location vehicle_info employment_status',
        populate: { path: 'department_id', select: 'name' }
      })
      .populate('approved_by', 'full_name')
      .sort({ created_at: -1 });

    if (pagination.enabled) {
      requestQuery = requestQuery.skip(pagination.skip).limit(pagination.limit);
    }

    const [requests, total] = await Promise.all([
      requestQuery,
      pagination.enabled ? Request.countDocuments(requestFilter) : Promise.resolve(0),
    ]);

    const formatted = requests.map(r => toRequestListItem(r, {}, { includeHeavyFields: !pagination.enabled }));

    if (!pagination.enabled) return res.json(formatted);
    return res.json({
      requests: formatted,
      pagination: {
        page: pagination.page,
        limit: pagination.limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / pagination.limit)),
      },
    });
  } catch (error) {
    console.error('GetPendingRequests error:', error);
    res.status(500).json({ error: 'Lỗi lấy danh sách đơn chờ duyệt.' });
  }
};

// GET /api/requests/company — Bảng đơn công khai toàn công ty (mọi nhân sự đã đăng nhập)
// Quyết định 09/12/2026: công khai để minh bạch công/đơn của nhau, nhưng KHÔNG lộ:
//  - Lý do chi tiết của đơn nhạy cảm (nghỉ ốm, thai sản, việc riêng, không lương)
//  - Ảnh minh chứng, thông tin xe, snapshot, toạ độ
const COMPANY_SENSITIVE_TYPES = ['sick_leave', 'maternity_leave', 'special_leave', 'unpaid_leave'];

const getCompanyRequests = async (req, res) => {
  try {
    const qMonth = normalizeMonthParam(req.query.month);
    const monthParam = /^\d{4}-\d{2}$/.test(qMonth)
      ? qMonth
      : getVnToday().slice(0, 7);

    const filter = {
      // Chỉ đơn đã duyệt mới lên bảng công khai (đơn chờ/từ chối vẫn riêng tư)
      status: 'approved',
      start_date: monthRange(monthParam.slice(0, 4), monthParam.slice(5, 7)),
    };
    if (req.query.type) filter.type = String(req.query.type);

    const pagination = getRequestPagination(req.query);
    const requestQuery = Request.find(filter)
      .populate({
        path: 'user_id',
        select: 'full_name avatar_url employee_code position department_id',
        populate: { path: 'department_id', select: 'name' },
      })
      .sort({ start_date: -1, created_at: -1 });

    if (pagination.enabled) {
      requestQuery.skip(pagination.skip).limit(pagination.limit);
    }

    const [requests, total] = await Promise.all([
      requestQuery,
      pagination.enabled ? Request.countDocuments(filter) : Promise.resolve(0),
    ]);

    const items = requests.map((request) => {
      const obj = request.toObject ? request.toObject() : request;
      const isSensitive = COMPANY_SENSITIVE_TYPES.includes(obj.type);
      const reasonCategoryMeta = obj.reason_category
        ? (REQUEST_TYPES[obj.type]?.reasonCategories || {})[obj.reason_category]
        : null;

      return {
        id: obj._id,
        _id: obj._id,
        user_id: obj.user_id?._id || obj.user_id || null,
        user_name: obj.user_id?.full_name || 'Nhân viên',
        user_avatar: obj.user_id?.avatar_url || null,
        user_code: obj.user_id?.employee_code || null,
        position: obj.user_id?.position || null,
        department_name: obj.user_id?.department_id?.name || null,
        type: obj.type,
        type_label: TYPE_LABELS[obj.type] || obj.type,
        start_date: obj.start_date,
        end_date: obj.end_date || obj.start_date,
        start_time: obj.start_time || null,
        end_time: obj.end_time || null,
        status: obj.status,
        approved_at: obj.approved_at || null,
        // Lý do: chỉ hiện với đơn không nhạy cảm
        reason: isSensitive ? null : (obj.reason || null),
        reason_hidden: isSensitive,
        // Lý do cụ thể (hỷ/tang, thai sản...) luôn ẩn trên bảng công khai
        reason_category_label: isSensitive ? null : (reasonCategoryMeta?.label || null),
        project_name: (obj.type === 'business_trip' || obj.type === 'foreign_trip') ? (obj.project_name || null) : null,
      };
    });

    if (!pagination.enabled) return res.json(items);
    return res.json({
      requests: items,
      pagination: {
        page: pagination.page,
        limit: pagination.limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / pagination.limit)),
      },
    });
  } catch (error) {
    console.error('GetCompanyRequests error:', error);
    res.status(500).json({ error: 'Lỗi lấy bảng đơn công khai.' });
  }
};

// GET /api/requests/:id/attachment - Chỉ tải ảnh lớn khi người dùng yêu cầu xem
const getRequestAttachment = async (req, res) => {
  try {
    const request = await Request.findById(req.params.id).select('user_id attachment_url');
    if (!request) return res.status(404).json({ error: 'Không tìm thấy đơn.' });

    const ownerId = String(request.user_id?._id || request.user_id || '');
    const actorId = String(req.user?._id || '');
    const canView = ownerId === actorId
      || req.user?.role === 'admin'
      || (isLeaderRole(req.user) && await canManageUserId(req.user, ownerId));
    if (!canView) return res.status(403).json({ error: 'Bạn không có quyền xem ảnh minh chứng này.' });
    if (!request.attachment_url) return res.status(404).json({ error: 'Đơn này không có ảnh minh chứng.' });

    res.set('Cache-Control', 'private, max-age=300');
    return res.json({ attachment_url: request.attachment_url });
  } catch (error) {
    console.error('GetRequestAttachment error:', error);
    return res.status(500).json({ error: 'Lỗi tải ảnh minh chứng.' });
  }
};

// PUT /api/requests/:id/approve
const approveRequest = async (req, res) => {
  const { id } = req.params;
  const { reviewer_note } = req.body;

  // 1. Fail-Fast: Kiểm tra trạng thái kết nối & topology trước mọi thao tác DB [P1, P2]
  const topologyStatus = getTopologyStatus();
  if (topologyStatus.requiresTransaction && (topologyStatus.readyState !== 1 || typeof mongoose.startSession !== 'function')) {
    return res.status(500).json({
      error: 'Lỗi kết nối cơ sở dữ liệu: Trạng thái kết nối MongoDB không khả dụng để thiết lập phiên giao dịch an toàn. Yêu cầu bị hủy theo chính sách Fail-Closed.',
    });
  }

  let session = null;
  let useCallbackTx = false;
  let hasManualTx = false;

  // [P1, P2] Session Setup & Leak Prevention
  try {
    if (topologyStatus.requiresTransaction) {
      try {
        session = await mongoose.startSession();
        if (!session) {
          return res.status(500).json({
            error: 'Lỗi thiết lập giao dịch: Phiên giao dịch MongoDB khởi tạo không thành công (null session). Yêu cầu bị hủy theo chính sách Fail-Closed.',
          });
        }
        useCallbackTx = typeof session.withTransaction === 'function';
        hasManualTx = typeof session.startTransaction === 'function' && typeof session.commitTransaction === 'function';
        if (!useCallbackTx && !hasManualTx) {
          try { await session.endSession(); } catch (_) {}
          return res.status(500).json({
            error: 'Lỗi thiết lập giao dịch: Phiên giao dịch thiếu phương thức transaction hợp lệ. Yêu cầu bị hủy theo chính sách Fail-Closed.',
          });
        }
      } catch (sessInitErr) {
        console.error('Session start failed:', sessInitErr);
        return res.status(500).json({
          error: 'Lỗi thiết lập giao dịch: Không thể khởi tạo phiên giao dịch an toàn trên MongoDB Atlas. Yêu cầu bị hủy theo chính sách Fail-Closed.',
        });
      }
    } else if (topologyStatus.isTestEnv && typeof mongoose.startSession === 'function') {
      // In-memory test runner session
      try {
        session = await mongoose.startSession();
        useCallbackTx = Boolean(session && typeof session.withTransaction === 'function');
        hasManualTx = Boolean(session && typeof session.startTransaction === 'function' && typeof session.commitTransaction === 'function');
      } catch (_) {
        session = null;
        useCallbackTx = false;
        hasManualTx = false;
      }
    } else {
      session = null;
      useCallbackTx = false;
      hasManualTx = false;
    }
  } catch (initErr) {
    console.error('Session init error:', initErr);
    return res.status(500).json({ error: 'Lỗi khởi tạo phiên làm việc cơ sở dữ liệu.' });
  }

  let isCommitted = false;
  let updatedRequestDoc = null;
  let initialReq = null;

  try {
    // 2. Đọc và kiểm tra quyền trên đơn
    initialReq = await Request.findById(id);
    if (!initialReq || initialReq.status !== 'pending') {
      return res.status(404).json({ error: 'Không tìm thấy đơn hoặc đơn đã được xử lý.' });
    }

    // [P1] RBAC CHẤM CÔNG: Chỉ Admin mới có quyền duyệt đơn bổ sung giờ checkout (forgot_checkout)
    if (initialReq.type === 'forgot_checkout' && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Chỉ Quản trị viên (Admin) mới có quyền duyệt đơn bổ sung giờ checkout.' });
    }

    if (isLeaderRole(req.user) && !(await canManageUserId(req.user, initialReq.user_id))) {
      return res.status(403).json({ error: 'Bạn chỉ được duyệt đơn của nhân sự thuộc nhóm mình quản lý.' });
    }

    // [P1] Cưỡng chế targetDates chỉ có 1 ngày duy nhất cho forgot_checkout
    const targetDates = (initialReq.type === 'forgot_checkout') ? [initialReq.start_date] : getDatesInRange(initialReq.start_date, initialReq.end_date);

    // 3. Pre-init TimesheetLock documents ngoài transaction sau khi đã qua fail-fast connection check
    await preInitTimesheetLocks(targetDates, initialReq.user_id);

    // 4. Định nghĩa khối Mutation thực thi trong Transaction Session
    const executeMutation = async (activeSession) => {
      let reqQuery = Request.findOne({ _id: id, status: 'pending' });
      if (activeSession && typeof reqQuery.session === 'function') reqQuery = reqQuery.session(activeSession);
      const request = await reqQuery;

      if (!request) {
        const err = new Error('Không tìm thấy đơn hoặc đơn đã được xử lý.');
        err.statusCode = 404;
        throw err;
      }

      // Write-Intent Guard khóa trạng thái TimesheetLock ngay trong Transaction Session [P1]
      await guardTimesheetLocksInTx(targetDates, request.user_id, activeSession);

      // Nếu là đơn forgot_checkout: Kiểm tra lại Attendance tại thời điểm duyệt [P1]
      if (request.type === 'forgot_checkout') {
        // Bàn tròn 17 (review Antigravity): đơn auto-heal của tháng ĐÃ KHÓA không mang giờ đề xuất
        // (end_time null) — để duyệt trực tiếp là ghi đè sổ cái đã chốt. Chặn bằng message rõ nghĩa.
        if (request.source_attendance_id && !request.end_time && !request.start_time) {
          const err = new Error('Đơn tự sinh của tháng công đã chốt — Admin vui lòng MỞ KHÓA bảng công rồi xử lý bằng Override, không duyệt đơn này trực tiếp.');
          err.statusCode = 400;
          throw err;
        }
        let attQuery = Attendance.findOne({ user_id: request.user_id, date: request.start_date });
        if (activeSession && typeof attQuery.session === 'function') attQuery = attQuery.session(activeSession);
        const existingAtt = await attQuery;

        if (!existingAtt || !existingAtt.check_in_time) {
          const err = new Error(`Ngày ${request.start_date} chưa có dữ liệu check-in hợp lệ để bổ sung giờ checkout.`);
          err.statusCode = 400;
          throw err;
        }
        // Bàn tròn 17: ca khép TẠM bởi auto-heal (RT17) chưa phải dữ liệu thật —
        // cho phép duyệt đơn để chốt đúng giờ nhân viên giải trình ở bloc dưới.
        const isAutoHealProvisional = String(existingAtt.check_out_note || '').startsWith('RT17-AUTO-HEAL');
        if (existingAtt.check_out_time && !isAutoHealProvisional) {
          const formattedOut = new Date(existingAtt.check_out_time).toLocaleTimeString('vi-VN', {
            hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh'
          });
          const err = new Error(`Ngày ${request.start_date} đã có dữ liệu checkout thực tế (${formattedOut}). Không thể duyệt bổ sung giờ ra để tránh ghi đè dữ liệu.`);
          err.statusCode = 409;
          throw err;
        }

        // [P1] Re-check giờ checkout đề xuất so với giờ check-in thực tế
        const proposedTime = request.end_time || request.start_time || '18:30';
        const [outH, outM] = proposedTime.split(':').map(Number);
        const targetEndDate = request.end_date || request.start_date;
        const proposedCheckoutDateTime = new Date(`${targetEndDate}T${String(outH).padStart(2, '0')}:${String(outM).padStart(2, '0')}:00+07:00`);

        const checkInDate = new Date(existingAtt.check_in_time);
        const checkInH = parseInt(checkInDate.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' }), 10);
        const checkInM = parseInt(checkInDate.toLocaleTimeString('en-US', { hour12: false, minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' }), 10);
        const checkInStr = `${String(checkInH).padStart(2, '0')}:${String(checkInM).padStart(2, '0')}`;

        if (proposedCheckoutDateTime.getTime() <= checkInDate.getTime()) {
          const err = new Error(`Giờ checkout đề xuất (${proposedTime}) phải sau giờ check-in thực tế (${checkInStr}).`);
          err.statusCode = 400;
          throw err;
        }
      }

      // Thu thập snapshot trước khi duyệt để hoàn tác chính xác 100% [P1]
      const attSnapshots = [];
      for (const d of targetDates) {
        let existingAttQuery = Attendance.findOne({ user_id: request.user_id, date: d });
        if (activeSession && typeof existingAttQuery.session === 'function') existingAttQuery = existingAttQuery.session(activeSession);
        const existingAtt = await existingAttQuery;

        if (existingAtt) {
          attSnapshots.push({
            date: d,
            was_created: false,
            doc: {
              status: existingAtt.status,
              work_units: existingAtt.work_units,
              total_hours: existingAtt.total_hours,
              ot_hours: existingAtt.ot_hours,
              is_overnight: existingAtt.is_overnight,
              ot_hours_proposed: existingAtt.ot_hours_proposed,
              ot_status: existingAtt.ot_status,
              ot_approved_by: existingAtt.ot_approved_by,
              ot_approved_at: existingAtt.ot_approved_at,
              ot_reviewer_note: existingAtt.ot_reviewer_note,
              ot_adjustment_reason: existingAtt.ot_adjustment_reason,
              is_late: existingAtt.is_late,
              late_minutes: existingAtt.late_minutes,
              late_tier: existingAtt.late_tier,
              is_early_leave: existingAtt.is_early_leave,
              early_minutes: existingAtt.early_minutes,
              check_in_type: existingAtt.check_in_type,
              check_in_time: existingAtt.check_in_time,
              check_out_time: existingAtt.check_out_time,
              notes: existingAtt.notes,
            },
          });
        } else {
          attSnapshots.push({
            date: d,
            was_created: true,
          });
        }
      }

      let userQuery = User.findById(request.user_id);
      if (activeSession && typeof userQuery.session === 'function') userQuery = userQuery.session(activeSession);
      const targetUser = await userQuery;

      const userVehicleSnapshot = targetUser
        ? {
            parking_location: targetUser.parking_location,
            vehicle_info: targetUser.vehicle_info,
          }
        : null;

      // Trừ ngày phép nếu là đơn nghỉ phép năm hoặc nghỉ ốm [P1 - Throw on error]
      // VR/TS/NB là nghỉ hưởng lương nhưng KHÔNG trừ quỹ phép (Quy chế Đ.7, Đ.10)
      if (['annual_leave', 'sick_leave'].includes(request.type)) {
        await deductLeaveOnApproval(request.user_id, request.type, request.start_date, request.end_date, activeSession);
      }

      // Cập nhật thông tin xe nếu là đơn đổi thông tin gửi xe
      if (request.type === 'vehicle_update' && (request.proposed_vehicle_info || request.proposed_parking_location)) {
        const updateVehicleFields = {};
        if (request.proposed_vehicle_info) updateVehicleFields.vehicle_info = request.proposed_vehicle_info;
        if (request.proposed_parking_location) updateVehicleFields.parking_location = request.proposed_parking_location;
        let updUserQuery = User.findByIdAndUpdate(request.user_id, updateVehicleFields);
        if (activeSession && typeof updUserQuery.session === 'function') updUserQuery = updUserQuery.session(activeSession);
        await updUserQuery;
      }

      // Lấy cấu hình ca làm việc từ SystemSetting [P2]
      let settingQuery = SystemSetting.findOne({ key: 'global' });
      if (activeSession && typeof settingQuery.session === 'function') settingQuery = settingQuery.session(activeSession);
      if (settingQuery && typeof settingQuery.select === 'function') {
        settingQuery = settingQuery.select('work_start_time work_end_time ot_start_time work_hours_per_day lunch_break_start lunch_break_end');
      }
      if (settingQuery && typeof settingQuery.lean === 'function') settingQuery = settingQuery.lean();
      const systemSetting = await settingQuery || {};
      const workEndTime = systemSetting.work_end_time || '18:30';
      const otStartTime = systemSetting.ot_start_time || '18:30';

      // Tính toán số giờ OT nếu là đơn tăng ca (Hỗ trợ ca OT xuyên đêm qua 0h)
      let calculatedOtHours = 0;
      if (request.type === 'overtime') {
        if (request.start_time && request.end_time) {
          const otStartDate = targetDates[0] || request.start_date;
          let otEndDate = request.end_date || otStartDate;
          const startClock = request.start_time.length === 5 ? `${request.start_time}:00` : request.start_time;
          const endClock = request.end_time.length === 5 ? `${request.end_time}:00` : request.end_time;
          
          if (endClock < startClock && otEndDate === otStartDate) {
            const nextDt = new Date(otStartDate + 'T00:00:00+07:00');
            nextDt.setDate(nextDt.getDate() + 1);
            otEndDate = nextDt.toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });
          }
          
          const startDateTime = new Date(`${otStartDate}T${startClock}+07:00`);
          const endDateTime = new Date(`${otEndDate}T${endClock}+07:00`);
          calculatedOtHours = calculateOT(startDateTime, endDateTime, otStartTime);
          if (calculatedOtHours <= 0) {
            const err = new Error(`Khoảng tăng ca phải có thời gian làm việc sau ${otStartTime}.`);
            err.statusCode = 400;
            throw err;
          }
        } else {
          // Giữ tương thích cho đơn legacy không lưu khoảng giờ.
          calculatedOtHours = 2.0;
        }
      }

      // Đồng bộ tất cả ngày trong targetDates vào Bảng Chấm Công (Attendance)
      for (const d of targetDates) {
        let attItemQuery = Attendance.findOne({ user_id: request.user_id, date: d });
        if (activeSession && typeof attItemQuery.session === 'function') attItemQuery = attItemQuery.session(activeSession);
        let att = await attItemQuery;

        if (att) {
          const currentWorkUnits = Number(att.work_units);
          const holidayWorkUnits = [1.5, 1.75, 2, 3].includes(currentWorkUnits)
            ? normalizeHolidayMultiplier(currentWorkUnits)
            : null;

          if (request.type === 'forgot_checkout') {
            const proposedTime = request.end_time || request.start_time || workEndTime;
            const [outH, outM] = proposedTime.split(':').map(Number);
            const targetEndDate = request.end_date || d;
            const isOvernight = targetEndDate > d;
            const checkOutDate = new Date(`${targetEndDate}T${String(outH).padStart(2, '0')}:${String(outM).padStart(2, '0')}:00+07:00`);
            att.check_out_time = checkOutDate;

            const metrics = calculateAttendanceMetrics(att.check_in_time, checkOutDate, {
              workEndTime,
              otStartTime,
              lunchStart: systemSetting.lunch_break_start || DEFAULT_SHIFT_WINDOWS.lunchStart,
              lunchEnd: systemSetting.lunch_break_end || DEFAULT_SHIFT_WINDOWS.lunchEnd,
            });
            att.total_hours = metrics.totalHours;
            att.ot_hours = metrics.otHours;
            att.ot_hours_proposed = metrics.otHours;
            att.is_overnight = isOvernight;
            att.ot_status = metrics.otHours > 0 ? 'approved' : 'none';
            att.ot_approved_by = req.user._id;
            att.ot_approved_at = new Date();
            att.is_early_leave = metrics.isEarlyLeave;
            att.early_minutes = metrics.earlyMinutes;

            att.status = 'present';
            if (att.work_units == null || att.work_units === 0) {
              // Chốt công theo giờ TRONG KHUNG CA của ngày đã bổ sung checkout
              // (đi muộn không được bù bằng giờ OT — khách chốt 07/12/2026)
              const workedUnits = calculateWorkedWorkUnits(att.check_in_time, checkOutDate, {
                standardMinutes: (Number(systemSetting.work_hours_per_day) || 8) * 60,
                workStart: systemSetting.work_start_time || DEFAULT_SHIFT_WINDOWS.workStart,
                lunchStart: systemSetting.lunch_break_start || DEFAULT_SHIFT_WINDOWS.lunchStart,
                lunchEnd: systemSetting.lunch_break_end || DEFAULT_SHIFT_WINDOWS.lunchEnd,
                workEnd: systemSetting.work_end_time || DEFAULT_SHIFT_WINDOWS.workEnd,
              });
              att.work_units = workedUnits.workUnits;
            }
            const timeLabel = isOvernight ? `${d} ➔ ${targetEndDate} ${proposedTime}` : proposedTime;
            att.notes = (att.notes ? att.notes + ' | ' : '') + `Duyệt bổ sung checkout ${timeLabel} (${request.reason})`;
            // Bàn tròn 17: nếu ca này từng được auto-heal khép tạm, duyệt đơn = hậu kiểm xong
            // → xóa cờ pending_review/flagged để ca trở về trạng thái công bình thường.
            if (String(att.check_out_note || '').startsWith('RT17-AUTO-HEAL')) {
              // GIỮ nguyên check_out_note: dòng note RT17 chính là dấu vết kiểm quota
              // 2 lần/tháng của attendanceController — xóa note là vô hiệu hóa chống lạm dụng.
              // Duyệt xong cũng không thể phát sinh đơn thứ hai cho ngày này: guard lúc
              // tạo đơn (bloc 'đã có dữ liệu checkout') không miễn trừ ca provisional.
              att.verification_status = 'approved';
              att.is_flagged = false;
              att.flag_reason = null;
              att.reviewed_by = req.user._id;
              att.reviewed_at = new Date();
              att.reviewer_note = request.reviewer_note || 'Admin duyệt đơn bổ sung checkout (RT17 auto-heal)';
            }
            await att.save(activeSession ? { session: activeSession } : undefined);
          } else if (['late', 'early_leave', 'forgot_checkin', 'other'].includes(request.type)) {
            att.is_late = false;
            att.late_minutes = 0;
            att.late_tier = 'on_time';
            att.is_early_leave = false;
            att.early_minutes = 0;
            att.work_units = holidayWorkUnits ?? 1.0;
            att.notes = `Đã duyệt đơn (${TYPE_LABELS[request.type] || request.type}: ${request.reason}) - Hoàn ${holidayWorkUnits ?? 1.0} công`;
            await att.save(activeSession ? { session: activeSession } : undefined);
          } else if (['business_trip', 'foreign_trip'].includes(request.type)) {
            att.check_in_type = 'site';
            att.status = 'present';
            att.work_units = holidayWorkUnits ?? 1.0;
            att.is_late = false;
            att.late_minutes = 0;
            att.late_tier = 'on_time';
            att.total_hours = Math.max(att.total_hours || 0, 8.5);
            att.notes = `Đã duyệt công tác (${TYPE_LABELS[request.type] || request.type}: ${request.reason})`;
            await att.save(activeSession ? { session: activeSession } : undefined);
          } else if (request.type === 'wfh') {
            att.check_in_type = 'wfh';
            att.status = 'present';
            att.work_units = holidayWorkUnits ?? 1.0;
            att.is_late = false;
            att.late_minutes = 0;
            att.late_tier = 'on_time';
            att.total_hours = Math.max(att.total_hours || 0, 8.5);
            att.notes = `Đã duyệt làm việc từ xa WFH (${request.reason})`;
            await att.save(activeSession ? { session: activeSession } : undefined);
          } else if (['annual_leave', 'sick_leave'].includes(request.type)) {
            att.status = 'leave';
            att.work_units = 1.0;
            att.total_hours = 8.5;
            att.is_late = false;
            att.late_minutes = 0;
            att.late_tier = 'on_time';
            att.notes = `Đã duyệt nghỉ phép (${TYPE_LABELS[request.type] || request.type}: ${request.reason})`;
            await att.save(activeSession ? { session: activeSession } : undefined);
          } else if (['special_leave', 'maternity_leave', 'compensatory_leave'].includes(request.type)) {
            // Ký hiệu VR/TS/NB trong notes là khóa nhận diện của timesheetSymbol.js — không đổi chuỗi
            const noteBytype = {
              special_leave: 'Nghỉ Hỷ/Tang/Việc riêng (VR)',
              maternity_leave: 'Thai sản/Khám thai/Dưỡng sức (TS)',
              compensatory_leave: 'Đổi ca/Nghỉ bù (NB)',
            };
            att.status = 'leave';
            att.work_units = 1.0;
            att.total_hours = 8.5;
            att.is_late = false;
            att.late_minutes = 0;
            att.late_tier = 'on_time';
            att.check_in_type = 'office';
            att.notes = noteBytype[request.type];
            await att.save(activeSession ? { session: activeSession } : undefined);
          } else if (request.type === 'unpaid_leave') {
            att.status = 'leave';
            att.work_units = 0.0;
            att.total_hours = 0;
            att.is_late = false;
            att.late_minutes = 0;
            att.late_tier = 'on_time';
            att.notes = `Đã duyệt nghỉ không lương (KL: ${request.reason})`;
            await att.save(activeSession ? { session: activeSession } : undefined);
          } else if (request.type === 'overtime') {
            // Giờ OT được Admin duyệt là giá trị cuối cùng, không cộng lặp với OT tự động.
            att.ot_hours = calculatedOtHours;
            att.ot_status = 'approved';
            att.ot_approved_by = req.user._id;
            att.ot_approved_at = new Date();
            if (!att.ot_hours_proposed) att.ot_hours_proposed = calculatedOtHours;
            att.notes = (att.notes ? att.notes + ' | ' : '') + `Duyệt tăng ca OT ${calculatedOtHours}h (${request.reason})`;
            await att.save(activeSession ? { session: activeSession } : undefined);
          }
        } else {
          // Chưa có bản ghi điểm danh trong ngày này -> Tạo mới
          if (['annual_leave', 'sick_leave'].includes(request.type)) {
            const createData = {
              user_id: request.user_id,
              date: d,
              check_in_type: 'office',
              status: 'leave',
              total_hours: 8.5,
              work_units: 1.0,
              is_late: false,
              late_minutes: 0,
              late_tier: 'on_time',
              notes: `Được duyệt đơn: ${TYPE_LABELS[request.type] || request.type} (${request.reason})`,
            };
            await Attendance.create(
              activeSession ? [createData] : createData,
              activeSession ? { session: activeSession } : undefined
            );
          } else if (['special_leave', 'maternity_leave', 'compensatory_leave'].includes(request.type)) {
            const noteBytype = {
              special_leave: 'Nghỉ Hỷ/Tang/Việc riêng (VR)',
              maternity_leave: 'Thai sản/Khám thai/Dưỡng sức (TS)',
              compensatory_leave: 'Đổi ca/Nghỉ bù (NB)',
            };
            const createData = {
              user_id: request.user_id,
              date: d,
              check_in_type: 'office',
              status: 'leave',
              total_hours: 8.5,
              work_units: 1.0,
              is_late: false,
              late_minutes: 0,
              late_tier: 'on_time',
              notes: noteBytype[request.type],
            };
            await Attendance.create(
              activeSession ? [createData] : createData,
              activeSession ? { session: activeSession } : undefined
            );
          } else if (request.type === 'unpaid_leave') {
            const createData = {
              user_id: request.user_id,
              date: d,
              check_in_type: 'office',
              status: 'leave',
              total_hours: 0,
              work_units: 0.0,
              is_late: false,
              late_minutes: 0,
              late_tier: 'on_time',
              notes: `Được duyệt đơn: ${TYPE_LABELS[request.type] || request.type} (${request.reason})`,
            };
            await Attendance.create(
              activeSession ? [createData] : createData,
              activeSession ? { session: activeSession } : undefined
            );
          } else if (['business_trip', 'foreign_trip'].includes(request.type)) {
            const createData = {
              user_id: request.user_id,
              date: d,
              check_in_type: 'site',
              status: 'present',
              total_hours: 8.5,
              work_units: 1.0,
              is_late: false,
              late_minutes: 0,
              late_tier: 'on_time',
              notes: `Được duyệt công tác: ${TYPE_LABELS[request.type] || request.type} (${request.reason})`,
            };
            await Attendance.create(
              activeSession ? [createData] : createData,
              activeSession ? { session: activeSession } : undefined
            );
          } else if (request.type === 'wfh') {
            const createData = {
              user_id: request.user_id,
              date: d,
              check_in_type: 'wfh',
              status: 'present',
              total_hours: 8.5,
              work_units: 1.0,
              is_late: false,
              late_minutes: 0,
              late_tier: 'on_time',
              notes: `Được duyệt WFH: ${request.reason}`,
            };
            await Attendance.create(
              activeSession ? [createData] : createData,
              activeSession ? { session: activeSession } : undefined
            );
          } else if (request.type === 'overtime') {
            const createData = {
              user_id: request.user_id,
              date: d,
              check_in_type: 'office',
              status: 'present',
              total_hours: calculatedOtHours,
              work_units: 0,
              ot_hours: calculatedOtHours,
              ot_hours_proposed: calculatedOtHours,
              ot_status: 'approved',
              ot_approved_by: req.user._id,
              ot_approved_at: new Date(),
              is_late: false,
              late_minutes: 0,
              late_tier: 'on_time',
              notes: `Được duyệt tăng ca OT ${calculatedOtHours}h (${request.reason})`,
            };
            await Attendance.create(
              activeSession ? [createData] : createData,
              activeSession ? { session: activeSession } : undefined
            );
          }
        }
      }

      // Cập nhật trạng thái Request và lưu snapshot_before
      request.status = 'approved';
      request.approved_by = req.user._id;
      request.approved_at = new Date();
      request.reviewer_note = reviewer_note ? reviewer_note.trim() : 'Đã duyệt';
      request.snapshot_before = {
        attendance_records: attSnapshots,
        user_vehicle: userVehicleSnapshot,
        calculated_ot_hours: calculatedOtHours,
      };
      await request.save(activeSession ? { session: activeSession } : undefined);
      updatedRequestDoc = request;
    };

    // 5. Thực thi Transaction bảo vệ nghiêm ngặt [P1]
    if (useCallbackTx && session) {
      await session.withTransaction(async () => {
        await executeMutation(session);
      });
      isCommitted = true;
    } else if (hasManualTx && session) {
      session.startTransaction();
      await executeMutation(session);
      try {
        await session.commitTransaction();
        isCommitted = true;
      } catch (commitErr) {
        if (commitErr.hasErrorLabel && commitErr.hasErrorLabel('UnknownTransactionCommitResult')) {
          try {
            await session.commitTransaction();
            isCommitted = true;
          } catch (retryErr) {
            console.error('Retry commit transaction failed:', retryErr);
            throw commitErr;
          }
        } else {
          throw commitErr;
        }
      }
    } else if (topologyStatus.isTestEnv && !session) {
      // Chỉ in-memory unit test mock không cung cấp startSession mới chạy trực tiếp
      await executeMutation(null);
      isCommitted = true;
    } else {
      return res.status(500).json({
        error: 'Lỗi bảo mật giao dịch: Hệ thống bắt buộc thực thi trong phiên giao dịch ACID (ReplicaSet). Thao tác bị hủy theo chính sách Fail-Closed.',
      });
    }
  } catch (error) {
    if (!isCommitted && session && !useCallbackTx && hasManualTx) {
      try { await session.abortTransaction(); } catch (_) {}
    }
    console.error('ApproveRequest error:', error);
    // [P2] Bảo mật thông tin: Không trả chi tiết lỗi DB nội bộ cho client ở mã lỗi 500
    if (error.statusCode && error.statusCode < 500) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    return res.status(500).json({ error: 'Lỗi duyệt đơn: Hệ thống xử lý giao dịch gặp sự cố.' });
  } finally {
    if (session) {
      try { await session.endSession(); } catch (endErr) { console.warn('End session warning:', endErr); }
    }
  }

  // 6. [P2] Post-Commit Isolation: Không gây lỗi 500 cho client khi dữ liệu đã commit thành công
  try {
    await upsertNotificationSpec(buildV2PostCommitSpec(initialReq, 'approved'));

    logAction({
      performed_by: req.user._id,
      action: 'REQUEST_APPROVED',
      target_model: 'Request',
      target_id: initialReq._id,
      description: `Duyệt đơn ${TYPE_LABELS[initialReq.type]} của nhân viên`,
      req,
    });
  } catch (postCommitErr) {
    console.error('Post-commit notification/audit error:', postCommitErr);
    await Request.updateOne({ _id: initialReq._id }, { $set: { notification_synced: false } }).catch(() => {});
  }

  // [P3] Trả về đối tượng Request đã cập nhật trạng thái mới nhất
  const responseData = updatedRequestDoc
    ? (updatedRequestDoc.toObject ? updatedRequestDoc.toObject() : updatedRequestDoc)
    : { ...initialReq.toObject ? initialReq.toObject() : initialReq, status: 'approved' };

  return res.json({
    message: 'Đã duyệt đơn và cập nhật bảng công thành công ✅',
    request: responseData,
  });
};

// PUT /api/requests/:id/reject
const rejectRequest = async (req, res) => {
  try {
    const { id } = req.params;
    const { reviewer_note } = req.body;

    if (!reviewer_note || !reviewer_note.trim()) {
      return res.status(400).json({ error: 'Vui lòng nhập lý do từ chối.' });
    }

    const request = await Request.findOne({ _id: id, status: 'pending' });
    if (!request) {
      return res.status(404).json({ error: 'Không tìm thấy đơn hoặc đơn đã được xử lý.' });
    }

    // [P1] RBAC: Chỉ Admin mới có quyền từ chối đơn forgot_checkout
    if (request.type === 'forgot_checkout' && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Chỉ Quản trị viên (Admin) mới có quyền từ chối đơn bổ sung giờ checkout.' });
    }

    if (isLeaderRole(req.user) && !(await canManageUserId(req.user, request.user_id))) {
      return res.status(403).json({ error: 'Bạn chỉ được từ chối đơn của nhân sự thuộc nhóm mình quản lý.' });
    }

    request.status = 'rejected';
    request.approved_by = req.user._id;
    request.approved_at = new Date();
    request.reviewer_note = reviewer_note.trim();
    await request.save();

    // Post-action notifications
    try {
      await upsertNotificationSpec(buildV2PostCommitSpec(request, 'rejected', reviewer_note.trim()));

      logAction({
        performed_by: req.user._id,
        action: 'REQUEST_REJECTED',
        target_model: 'Request',
        target_id: request._id,
        description: `Từ chối đơn ${TYPE_LABELS[request.type]}: ${reviewer_note}`,
        req,
      });
    } catch (notifyErr) {
      console.error('RejectRequest notification/audit error:', notifyErr.message);
      await Request.updateOne({ _id: request._id }, { $set: { notification_synced: false } }).catch(() => {});
    }

    const responseData = request.toObject ? request.toObject() : request;
    res.json({ message: 'Đã từ chối đơn ❌', request: responseData });
  } catch (error) {
    console.error('RejectRequest error:', error);
    if (error.statusCode && error.statusCode < 500) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    res.status(500).json({ error: 'Lỗi từ chối đơn: Hệ thống xử lý gặp sự cố.' });
  }
};

// PUT /api/requests/:id/revert - Hoàn tác trạng thái đơn về Chờ duyệt (Pending)
const revertRequest = async (req, res) => {
  const { id } = req.params;
  const { reason } = req.body;

  // 1. Fail-Fast: Kiểm tra trạng thái kết nối & topology trước mọi thao tác DB [P1, P2]
  const topologyStatus = getTopologyStatus();
  if (topologyStatus.requiresTransaction && (topologyStatus.readyState !== 1 || typeof mongoose.startSession !== 'function')) {
    return res.status(500).json({
      error: 'Lỗi kết nối cơ sở dữ liệu: Trạng thái kết nối MongoDB không khả dụng để thiết lập phiên giao dịch an toàn. Yêu cầu bị hủy theo chính sách Fail-Closed.',
    });
  }

  let session = null;
  let useCallbackTx = false;
  let hasManualTx = false;

  try {
    if (topologyStatus.requiresTransaction) {
      try {
        session = await mongoose.startSession();
        if (!session) {
          return res.status(500).json({
            error: 'Lỗi thiết lập giao dịch: Phiên giao dịch MongoDB khởi tạo không thành công (null session). Yêu cầu bị hủy theo chính sách Fail-Closed.',
          });
        }
        useCallbackTx = typeof session.withTransaction === 'function';
        hasManualTx = typeof session.startTransaction === 'function' && typeof session.commitTransaction === 'function';
        if (!useCallbackTx && !hasManualTx) {
          try { await session.endSession(); } catch (_) {}
          return res.status(500).json({
            error: 'Lỗi thiết lập giao dịch: Phiên giao dịch thiếu phương thức transaction hợp lệ. Yêu cầu bị hủy theo chính sách Fail-Closed.',
          });
        }
      } catch (sessInitErr) {
        return res.status(500).json({
          error: 'Lỗi thiết lập giao dịch: Không thể khởi tạo phiên giao dịch an toàn trên MongoDB Atlas. Yêu cầu bị hủy theo chính sách Fail-Closed.',
        });
      }
    } else if (topologyStatus.isTestEnv && typeof mongoose.startSession === 'function') {
      try {
        session = await mongoose.startSession();
        useCallbackTx = Boolean(session && typeof session.withTransaction === 'function');
        hasManualTx = Boolean(session && typeof session.startTransaction === 'function' && typeof session.commitTransaction === 'function');
      } catch (_) {
        session = null;
        useCallbackTx = false;
        hasManualTx = false;
      }
    } else {
      session = null;
      useCallbackTx = false;
      hasManualTx = false;
    }
  } catch (initErr) {
    console.error('Session init error in revert:', initErr);
    return res.status(500).json({ error: 'Lỗi khởi tạo phiên làm việc cơ sở dữ liệu.' });
  }

  let isCommitted = false;
  let updatedRequestDoc = null;
  let initialReq = null;

  try {
    // 2. Đọc và kiểm tra quyền trên đơn
    initialReq = await Request.findById(id);
    if (!initialReq) {
      return res.status(404).json({ error: 'Không tìm thấy đơn.' });
    }

    const isOwner = initialReq.user_id.toString() === req.user._id.toString();
    const isAdmin = req.user.role === 'admin';
    const isLeader = isLeaderRole(req.user);

    // [P1] RBAC: forgot_checkout chỉ Admin được hoàn tác
    if (initialReq.type === 'forgot_checkout' && !isAdmin) {
      return res.status(403).json({ error: 'Chỉ Quản trị viên (Admin) mới có quyền hoàn tác đơn bổ sung giờ checkout.' });
    }

    // [P1] PHÂN QUYỀN HOÀN TÁC: Nhân viên KHÔNG ĐƯỢC tự hoàn tác đơn đã duyệt
    if (initialReq.status === 'approved') {
      if (!isAdmin && !isLeader) {
        return res.status(403).json({ error: 'Chỉ Quản lý hoặc Admin mới có quyền hoàn tác đơn đã được phê duyệt.' });
      }

      if (isLeader) {
        const targetUser = await User.findById(initialReq.user_id);
        if (targetUser && targetUser.role === 'admin') {
          return res.status(403).json({ error: 'Leader không có quyền hoàn tác đơn của Admin.' });
        }
        if (!(await canManageUserId(req.user, initialReq.user_id))) {
          return res.status(403).json({ error: 'Bạn chỉ được hoàn tác đơn của nhân sự thuộc nhóm mình quản lý.' });
        }
      }
    } else {
      if (!isOwner && !isAdmin) {
        const canManage = isLeader && await canManageUserId(req.user, initialReq.user_id);
        if (!canManage) {
          return res.status(403).json({ error: 'Bạn không có quyền hoàn tác đơn này.' });
        }
      }
    }

    const targetDates = (initialReq.type === 'forgot_checkout') ? [initialReq.start_date] : getDatesInRange(initialReq.start_date, initialReq.end_date);

    // 3. Pre-init lock documents
    await preInitTimesheetLocks(targetDates, initialReq.user_id);

    // 4. Định nghĩa khối Mutation
    const executeMutation = async (activeSession) => {
      let reqQuery = Request.findById(id);
      if (activeSession && typeof reqQuery.session === 'function') reqQuery = reqQuery.session(activeSession);
      const request = await reqQuery;

      if (!request) {
        const err = new Error('Không tìm thấy đơn.');
        err.statusCode = 404;
        throw err;
      }

      // Write-Intent Guard kiểm tra & khóa TimesheetLock trong Transaction Session [P1]
      await guardTimesheetLocksInTx(targetDates, request.user_id, activeSession);

      // Nếu đơn trước đó đã được approved: hoàn nguyên snapshot 100% [P1]
      if (request.status === 'approved') {
        await restoreRequestSnapshot(request, activeSession);
      }

      const previousStatus = request.status;
      request.status = 'pending';
      request.approved_by = null;
      request.approved_at = null;
      request.snapshot_before = null;
      request.reviewer_note = reason ? `Đã hoàn tác (Lý do: ${reason})` : 'Đã hoàn tác về chờ duyệt';
      await request.save(activeSession ? { session: activeSession } : undefined);
      updatedRequestDoc = request;
    };

    if (useCallbackTx && session) {
      await session.withTransaction(async () => {
        await executeMutation(session);
      });
      isCommitted = true;
    } else if (hasManualTx && session) {
      session.startTransaction();
      await executeMutation(session);
      try {
        await session.commitTransaction();
        isCommitted = true;
      } catch (commitErr) {
        if (commitErr.hasErrorLabel && commitErr.hasErrorLabel('UnknownTransactionCommitResult')) {
          try {
            await session.commitTransaction();
            isCommitted = true;
          } catch (retryErr) {
            console.error('Retry commit transaction failed:', retryErr);
            throw commitErr;
          }
        } else {
          throw commitErr;
        }
      }
    } else if (topologyStatus.isTestEnv && !session) {
      await executeMutation(null);
      isCommitted = true;
    } else {
      return res.status(500).json({
        error: 'Lỗi bảo mật giao dịch: Hệ thống bắt buộc thực thi trong phiên giao dịch ACID (ReplicaSet). Thao tác bị hủy theo chính sách Fail-Closed.',
      });
    }
  } catch (error) {
    if (!isCommitted && session && !useCallbackTx && hasManualTx) {
      try { await session.abortTransaction(); } catch (_) {}
    }
    console.error('RevertRequest error:', error);
    if (error.statusCode && error.statusCode < 500) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    return res.status(500).json({ error: 'Lỗi hoàn tác đơn: Hệ thống xử lý gặp sự cố.' });
  } finally {
    if (session) {
      try { await session.endSession(); } catch (endErr) { console.warn('End session warning:', endErr); }
    }
  }

  // [P2] Post-Commit Isolation
  try {
    if (initialReq.user_id.toString() !== req.user._id.toString()) {
      await upsertNotificationSpec(buildV2PostCommitSpec(initialReq, 'reverted'));
    }

    logAction({
      performed_by: req.user._id,
      action: 'REQUEST_REVERTED',
      target_model: 'Request',
      target_id: initialReq._id,
      description: `Hoàn tác đơn ${TYPE_LABELS[initialReq.type]} từ ${initialReq.status} về pending`,
      req,
    });
  } catch (notifyErr) {
    console.error('RevertRequest notification/audit error:', notifyErr.message);
    await Request.updateOne({ _id: initialReq._id }, { $set: { notification_synced: false } }).catch(() => {});
  }

  // [P3] Trả về đối tượng Request mới nhất
  const responseData = updatedRequestDoc
    ? (updatedRequestDoc.toObject ? updatedRequestDoc.toObject() : updatedRequestDoc)
    : { ...initialReq.toObject ? initialReq.toObject() : initialReq, status: 'pending' };

  return res.json({ message: 'Đã hoàn tác đơn về trạng thái Chờ duyệt thành công! 🔄', request: responseData });
};

// DELETE /api/requests/:id - Xóa đơn
const deleteRequest = async (req, res) => {
  const { id } = req.params;

  // 1. Fail-Fast connection & topology check
  const topologyStatus = getTopologyStatus();
  if (topologyStatus.requiresTransaction && (topologyStatus.readyState !== 1 || typeof mongoose.startSession !== 'function')) {
    return res.status(500).json({
      error: 'Lỗi kết nối cơ sở dữ liệu: Trạng thái kết nối MongoDB không khả dụng để thiết lập phiên giao dịch an toàn. Yêu cầu bị hủy theo chính sách Fail-Closed.',
    });
  }

  let session = null;
  let useCallbackTx = false;
  let hasManualTx = false;

  try {
    if (topologyStatus.requiresTransaction) {
      try {
        session = await mongoose.startSession();
        if (!session) {
          return res.status(500).json({
            error: 'Lỗi thiết lập giao dịch: Phiên giao dịch MongoDB khởi tạo không thành công (null session). Yêu cầu bị hủy theo chính sách Fail-Closed.',
          });
        }
        useCallbackTx = typeof session.withTransaction === 'function';
        hasManualTx = typeof session.startTransaction === 'function' && typeof session.commitTransaction === 'function';
        if (!useCallbackTx && !hasManualTx) {
          try { await session.endSession(); } catch (_) {}
          return res.status(500).json({
            error: 'Lỗi thiết lập giao dịch: Phiên giao dịch thiếu phương thức transaction hợp lệ. Yêu cầu bị hủy theo chính sách Fail-Closed.',
          });
        }
      } catch (sessInitErr) {
        return res.status(500).json({
          error: 'Lỗi thiết lập giao dịch: Không thể khởi tạo phiên giao dịch an toàn trên MongoDB Atlas. Yêu cầu bị hủy theo chính sách Fail-Closed.',
        });
      }
    } else if (topologyStatus.isTestEnv && typeof mongoose.startSession === 'function') {
      try {
        session = await mongoose.startSession();
        useCallbackTx = Boolean(session && typeof session.withTransaction === 'function');
        hasManualTx = Boolean(session && typeof session.startTransaction === 'function' && typeof session.commitTransaction === 'function');
      } catch (_) {
        session = null;
        useCallbackTx = false;
        hasManualTx = false;
      }
    } else {
      session = null;
      useCallbackTx = false;
      hasManualTx = false;
    }
  } catch (initErr) {
    console.error('Session init error in delete:', initErr);
    return res.status(500).json({ error: 'Lỗi khởi tạo phiên làm việc cơ sở dữ liệu.' });
  }

  let isCommitted = false;
  let initialReq = null;

  try {
    // 2. Đọc và kiểm tra quyền
    initialReq = await Request.findById(id);
    if (!initialReq) {
      return res.status(404).json({ error: 'Không tìm thấy đơn.' });
    }

    const isOwner = initialReq.user_id.toString() === req.user._id.toString();
    const isAdmin = req.user.role === 'admin';
    const isLeader = isLeaderRole(req.user);

    // Nhân viên chỉ được xóa đơn của mình khi chưa duyệt (pending)
    if (isOwner && !isAdmin && !isLeader && initialReq.status === 'approved') {
      return res.status(403).json({ error: 'Không thể xóa đơn đã được duyệt. Vui lòng liên hệ Quản lý để hoàn tác trước.' });
    }

    if (!isOwner && !isAdmin) {
      const canManage = isLeader && await canManageUserId(req.user, initialReq.user_id);
      if (!canManage) {
        return res.status(403).json({ error: 'Bạn không có quyền xóa đơn này.' });
      }
    }

    const targetDates = (initialReq.type === 'forgot_checkout') ? [initialReq.start_date] : getDatesInRange(initialReq.start_date, initialReq.end_date);

    // 3. Pre-init lock documents
    if (initialReq.status === 'approved') {
      await preInitTimesheetLocks(targetDates, initialReq.user_id);
    }

    // 4. Mutation
    const executeMutation = async (activeSession) => {
      let reqQuery = Request.findById(id);
      if (activeSession && typeof reqQuery.session === 'function') reqQuery = reqQuery.session(activeSession);
      const request = await reqQuery;

      if (!request) {
        const err = new Error('Không tìm thấy đơn.');
        err.statusCode = 404;
        throw err;
      }

      // Kiểm tra Khóa Bảng Công (TimesheetLock) nếu đơn đã duyệt [P1]
      if (request.status === 'approved') {
        await guardTimesheetLocksInTx(targetDates, request.user_id, activeSession);
        await restoreRequestSnapshot(request, activeSession);
      }

      let delQuery = Request.findByIdAndDelete(id);
      if (activeSession && typeof delQuery.session === 'function') delQuery = delQuery.session(activeSession);
      await delQuery;
    };

    if (useCallbackTx && session) {
      await session.withTransaction(async () => {
        await executeMutation(session);
      });
      isCommitted = true;
    } else if (hasManualTx && session) {
      session.startTransaction();
      await executeMutation(session);
      try {
        await session.commitTransaction();
        isCommitted = true;
      } catch (commitErr) {
        if (commitErr.hasErrorLabel && commitErr.hasErrorLabel('UnknownTransactionCommitResult')) {
          try {
            await session.commitTransaction();
            isCommitted = true;
          } catch (retryErr) {
            console.error('Retry commit transaction failed:', retryErr);
            throw commitErr;
          }
        } else {
          throw commitErr;
        }
      }
    } else if (topologyStatus.isTestEnv && !session) {
      await executeMutation(null);
      isCommitted = true;
    } else {
      return res.status(500).json({
        error: 'Lỗi bảo mật giao dịch: Hệ thống bắt buộc thực thi trong phiên giao dịch ACID (ReplicaSet). Thao tác bị hủy theo chính sách Fail-Closed.',
      });
    }
  } catch (error) {
    if (!isCommitted && session && !useCallbackTx && hasManualTx) {
      try { await session.abortTransaction(); } catch (_) {}
    }
    console.error('DeleteRequest error:', error);
    if (error.statusCode && error.statusCode < 500) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    return res.status(500).json({ error: 'Lỗi xóa đơn: Hệ thống xử lý gặp sự cố.' });
  } finally {
    if (session) {
      try { await session.endSession(); } catch (endErr) { console.warn('End session warning:', endErr); }
    }
  }

  // [P2] Post-Commit Isolation
  try {
    logAction({
      performed_by: req.user._id,
      action: 'REQUEST_DELETED',
      target_model: 'Request',
      target_id: id,
      description: `Xóa đơn ${TYPE_LABELS[initialReq.type] || initialReq.type} ngày ${initialReq.start_date}`,
      req,
    });
  } catch (_) {}

  return res.json({ message: 'Đã xóa đơn thành công! 🗑️', deleted_id: id });
};

module.exports = {
  getMyRequests,
  getRequestAttachment,
  createRequest,
  getPendingRequests,
  getCompanyRequests,
  approveRequest,
  rejectRequest,
  revertRequest,
  deleteRequest,
  restoreRequestSnapshot,
  guardTimesheetLocksInTx,
  getTopologyStatus,
};
