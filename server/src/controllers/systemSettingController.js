// controllers/systemSettingController.js - He thong cai dat
const mongoose = require('mongoose');
const SystemSetting = require('../models/SystemSetting');
const { REQUEST_TYPES } = require('../utils/requestTypes');
const { logAction } = require('../utils/auditLogger');
const { invalidateAttendanceSettings } = require('../services/attendanceSettingsCache');

// Chỉ giữ các field hiển thị hợp lệ của một mục quy định đơn từ
const GUIDELINE_STRING_FIELDS = ['label', 'desc', 'timing', 'requirement', 'impact', 'color', 'bg'];

const sanitizeGuidelineEntry = (entry, rev) => {
  if (!entry || typeof entry !== 'object') return null;
  const clean = {};
  for (const field of GUIDELINE_STRING_FIELDS) {
    if (typeof entry[field] === 'string') clean[field] = entry[field];
  }
  if (Object.keys(clean).length === 0) return null;
  clean.rev = rev;
  return clean;
};

// Bản ghi đè cũ (không có rev, hoặc rev khác registry) sẽ bị bỏ để client dùng mặc định mới
// — nhờ đó sửa quy định trong code là production tự cập nhật (Quy chế ET-HR-2027).
const normalizeRequestGuidelines = (guidelines) => {
  if (!guidelines || typeof guidelines !== 'object') return guidelines;
  const normalized = {};
  for (const [type, entry] of Object.entries(guidelines)) {
    const meta = REQUEST_TYPES[type];
    if (!meta) continue; // loại đơn không còn tồn tại
    if (entry && typeof entry === 'object' && entry.rev === meta.rev) {
      const clean = sanitizeGuidelineEntry(entry, meta.rev);
      if (clean) normalized[type] = clean;
    }
  }
  return normalized;
};

// Chuẩn hóa payload từ client: chỉ nhận loại đơn hợp lệ, đóng dấu rev hiện hành
const sanitizeIncomingRequestGuidelines = (guidelines) => {
  if (!guidelines || typeof guidelines !== 'object') return guidelines;
  const sanitized = {};
  for (const [type, entry] of Object.entries(guidelines)) {
    const meta = REQUEST_TYPES[type];
    if (!meta) continue;
    const clean = sanitizeGuidelineEntry(entry, meta.rev);
    if (clean) sanitized[type] = clean;
  }
  return sanitized;
};

// GET /api/settings - Read-only public settings
const getSettings = async (req, res) => {
  try {
    const settings = await SystemSetting.findOne({ key: 'global' });
    if (settings) {
      const settingsObj = settings.toObject ? settings.toObject() : { ...settings };
      if (settingsObj.request_guidelines) {
        settingsObj.request_guidelines = normalizeRequestGuidelines(settingsObj.request_guidelines);
      }
      return res.json(settingsObj);
    }

    const defaults = new SystemSetting({ key: 'global' }).toObject();
    delete defaults._id;
    return res.json(defaults);
  } catch (error) {
    console.error('GetSettings error:', error);
    res.status(500).json({ error: 'Loi lay cai dat he thong.' });
  }
};

// Cờ cho phép ghi đè quy định đơn từ. Mặc định tắt: quy định do code (utils/requestTypes.js
// + DEFAULT_REQUEST_GUIDELINES phía client) quản lý theo Quy chế ET-HR-2027, tránh Admin
// vô tình lưu lại số liệu cũ. Bật cờ này khi cần Admin tự sửa nội dung từng loại đơn.
const ALLOW_CUSTOM_GUIDELINES = process.env.ALLOW_CUSTOM_REQUEST_GUIDELINES === 'true';

// PUT /api/settings
const updateSettings = async (req, res) => {
  try {
    let settings = await SystemSetting.findOne({ key: 'global' });
    if (!settings) settings = new SystemSetting({ key: 'global' });

    // Chỉ nhận các field cấu hình hợp lệ — chống mass assignment (không nhận _id, role, ...)
    const allowedFields = new Set([
      'work_start_time', 'work_end_time', 'lunch_break_start', 'lunch_break_end',
      'minor_late_mins', 'medium_late_mins', 'work_hours_per_day', 'ot_start_time', 'ot_mode',
      'working_days', 'holidays', 'makeup_days',
      'company_name', 'company_logo_url', 'company_address', 'email_footer_note',
      'announcement_display_days', 'anniversary_display_days',
      ...(ALLOW_CUSTOM_GUIDELINES ? ['request_guidelines'] : []),
    ]);

    // BE2-1/OP-5: chuẩn hóa trước, audit chỉ gồm field thực sự đổi (old -> new)
    const before = settings.toObject ? settings.toObject() : { ...settings };
    const changes = {};
    for (const [field, value] of Object.entries(req.body || {})) {
      if (!allowedFields.has(field)) continue;
      if (field === 'minor_late_mins' || field === 'medium_late_mins' || field === 'work_hours_per_day' || field === 'announcement_display_days' || field === 'anniversary_display_days') {
        const num = Number(value);
        changes[field] = field === 'work_hours_per_day'
          ? Math.min(16, Math.max(1, Math.round(num) || 8))
          : num;
      } else if (field === 'request_guidelines') {
        changes[field] = sanitizeIncomingRequestGuidelines(value);
      } else {
        changes[field] = value;
      }
    }

    const oldValues = {};
    const newValues = {};
    for (const [field, value] of Object.entries(changes)) {
      if (JSON.stringify(before[field] ?? null) !== JSON.stringify(value ?? null)) {
        oldValues[field] = before[field] ?? null;
        newValues[field] = value;
      }
    }

    const applyChanges = async (session) => {
      let doc = settings;
      if (session) {
        let query = SystemSetting.findOne({ key: 'global' });
        if (query && typeof query.session === 'function') query = query.session(session);
        doc = (await query) || settings;
      }
      for (const [field, value] of Object.entries(changes)) doc[field] = value;
      await doc.save(session ? { session } : undefined);
      if (Object.keys(newValues).length > 0 && req.user?._id) {
        const auditArgs = {
          performed_by: req.user._id,
          action: 'SYSTEM_SETTING_UPDATED',
          target_model: 'SystemSetting',
          target_id: doc._id,
          description: `Cập nhật cấu hình hệ thống: ${Object.keys(newValues).join(', ')}`,
          old_values: oldValues,
          new_values: newValues,
          req,
          session,
        };
        if (session) {
          // BE2-1: strict cùng transaction — lỗi audit rollback cả lần lưu cấu hình
          await logAction({ ...auditArgs, strict: true });
        } else {
          // Không có DB thật (mock/test): fire-and-forget như hành vi cũ, không chặn request
          logAction(auditArgs).catch(() => {});
        }
      }
      return doc;
    };

    let savedSettings = settings;
    if (mongoose.connection.readyState === 1) {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          savedSettings = await applyChanges(session);
        });
        invalidateAttendanceSettings();
      } finally {
        await session.endSession();
      }
    } else {
      savedSettings = await applyChanges(null);
      invalidateAttendanceSettings();
    }
    res.json({ message: 'Da luu cau hinh he thong thanh cong!', settings: savedSettings });
  } catch (error) {
    console.error('UpdateSettings error:', error);
    res.status(500).json({ error: 'Loi cap nhat cai dat he thong.' });
  }
};

module.exports = { getSettings, updateSettings };
