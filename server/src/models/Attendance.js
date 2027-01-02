// models/Attendance.js - MongoDB Schema Chấm công
const mongoose = require('mongoose');

const attendanceSchema = new mongoose.Schema(
  {
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    date: {
      type: String, // Format YYYY-MM-DD
      required: true,
    },
    check_in_time: {
      type: Date,
      default: null,
    },
    check_in_lat: {
      type: Number,
      default: null,
    },
    check_in_lng: {
      type: Number,
      default: null,
    },
    check_in_type: {
      type: String,
      enum: ['office', 'site', 'client', 'wfh'],
      required: true,
    },
    project_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Project',
      default: null,
    },
    project_name: {
      type: String,
      default: null,
    },
    check_in_note: {
      type: String,
      default: null,
    },
    check_out_time: {
      type: Date,
      default: null,
    },
    check_out_lat: {
      type: Number,
      default: null,
    },
    check_out_lng: {
      type: Number,
      default: null,
    },
    check_out_note: {
      type: String,
      default: null,
    },
    total_hours: {
      type: Number,
      default: 0,
    },
    // Số giờ làm Admin tự nhập (thay cho chấm công / ký hiệu làm tròn). Có giá trị -> T1/T3/T5 gợi ý dùng đúng số này.
    manual_hours: {
      type: Number,
      default: null,
    },
    ot_hours: {
      type: Number,
      default: 0,
    },
    // Ca làm việc xuyên ngày (kết thúc ở ngày tiếp theo)
    is_overnight: {
      type: Boolean,
      default: false,
    },
    // Số giờ OT tạm tính (được đề xuất khi checkout ca xuyên ngày, chờ Admin duyệt)
    ot_hours_proposed: {
      type: Number,
      default: 0,
    },
    // Trạng thái phê duyệt OT: 'none' | 'auto_approved' | 'pending_approval' | 'approved' | 'rejected'
    ot_status: {
      type: String,
      enum: ['none', 'auto_approved', 'pending_approval', 'approved', 'rejected'],
      default: 'none',
      index: true,
    },
    ot_approved_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    ot_approved_at: {
      type: Date,
      default: null,
    },
    ot_reviewer_note: {
      type: String,
      default: null,
    },
    ot_adjustment_reason: {
      type: String,
      default: null,
    },
    is_late: {
      type: Boolean,
      default: false,
    },
    late_minutes: {
      type: Number,
      default: 0,
    },
    late_tier: {
      type: String,
      enum: ['on_time', 'late_minor', 'late_medium', 'late_severe'],
      default: 'on_time',
    },
    is_early_leave: {
      type: Boolean,
      default: false,
    },
    early_minutes: {
      type: Number,
      default: 0,
    },
    auto_checkout: {
      type: Boolean,
      default: false,
    },
    status: {
      type: String,
      enum: ['present', 'late', 'half_day', 'absent', 'leave', 'holiday'],
      default: 'present',
    },
    notes: {
      type: String,
      default: null,
    },
    // Số công tính thực tế (1.0 hoặc 0.75 khi muộn > 30p)
    work_units: {
      type: Number,
      default: 1.0,
    },
    // OP-13: mốc ca đóng băng tại thời điểm chốt ca (checkout) để payroll không
    // trôi theo SystemSetting mới. null với bản ghi cũ -> đọc settings hiện hành.
    shift_snapshot: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    // Chế độ check-in (gps | photo | manual)
    check_in_mode: {
      type: String,
      enum: ['gps', 'photo', 'manual'],
      default: 'gps',
    },
    // Các trường chống gian lận & xác thực phần cứng
    hardware_uuid: {
      type: String,
      default: null,
      index: true,
    },
    is_flagged: {
      type: Boolean,
      default: false,
    },
    flag_reason: {
      type: String,
      default: null,
    },
    flag_reasons: [{
      type: String, // 'MULTI_ACCOUNT_SAME_DEVICE', 'SUSPICIOUS_LOCATION', 'GPS_OUTSIDE_PHOTO_FALLBACK', 'DEVICE_UNTRUSTED'
    }],
    device_name: {
      type: String,
      default: null,
    },
    selfie_url: {
      type: String,
      default: null,
    },
    verification_status: {
      type: String,
      enum: ['auto_approved', 'pending_review', 'approved', 'rejected'],
      default: 'auto_approved',
    },
    reviewed_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    reviewed_at: {
      type: Date,
      default: null,
    },
    reviewer_note: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

// Ràng buộc 1 user chỉ 1 bản ghi/ngày
attendanceSchema.index({ user_id: 1, date: 1 }, { unique: true });
// Exact same-device lookup for the daily anti-fraud guard. IP is deliberately
// excluded because many employees legitimately share one office/Wi-Fi IP.
attendanceSchema.index({ date: 1, hardware_uuid: 1, user_id: 1 });
// Hot queries: báo cáo/tháng/năm theo khoảng ngày, và danh sách ca cảnh báo/duyệt selfie.
attendanceSchema.index({ date: 1 });
attendanceSchema.index({ verification_status: 1, is_flagged: 1, date: -1 });

module.exports = mongoose.model('Attendance', attendanceSchema);
