// models/Request.js - MongoDB Schema Đơn từ giải trình
const mongoose = require('mongoose');

const requestSchema = new mongoose.Schema(
  {
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    type: {
      type: String,
      // 16 loại: 12 loại cũ + special_leave (VR) / maternity_leave (TS) /
      // compensatory_leave (NB) / night_shift (Đ). Danh mục chuẩn ở utils/requestTypes.js
      enum: ['late', 'early_leave', 'forgot_checkout', 'overtime', 'business_trip', 'foreign_trip', 'wfh', 'sick_leave', 'annual_leave', 'unpaid_leave', 'special_leave', 'maternity_leave', 'compensatory_leave', 'night_shift', 'vehicle_update', 'other'],
      required: true,
    },
    // Lý do cụ thể của đơn VR (marriage_self/marriage_child/funeral) và TS
    // (maternity/prenatal_check/recuperation). Các loại khác để null.
    reason_category: {
      type: String,
      default: null,
    },
    start_date: {
      type: String, // YYYY-MM-DD
      required: true,
    },
    end_date: {
      type: String,
      default: null,
    },
    start_time: {
      type: String,
      default: null,
    },
    end_time: {
      type: String,
      default: null,
    },
    proposed_parking_location: {
      type: String,
      default: null,
    },
    proposed_vehicle_info: {
      type: String,
      default: null,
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
    snapshot_before: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    reason: {
      type: String,
      required: true,
    },
    attachment_url: {
      type: String,
      default: null,
    },
    status: {
      type: String,
      enum: ['pending', 'approved', 'rejected'],
      default: 'pending',
    },
    approved_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    approved_at: {
      type: Date,
      default: null,
    },
    reviewer_note: {
      type: String,
      default: null,
    },
    // Bàn tròn 17: đơn auto-heal gắn với ca nguồn — chống tạo trùng & làm chìa khóa
    // thông hành khi tháng công đã khóa (null = đơn thường của nhân viên).
    source_attendance_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Attendance',
      default: null,
    },
    // false = luồng v2 đã tạo đơn nhưng gửi thông báo thất bại -> backfill sẽ cấp lại;
    // absent = đơn cũ trước nâng cấp -> chiếu/backfill theo baseline GET cũ.
    notification_synced: {
      type: Boolean,
      default: null,
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);


requestSchema.index({ user_id: 1, status: 1, created_at: -1 });
requestSchema.index({ status: 1, created_at: -1 });
// Bảng đơn công khai & lọc đơn theo trạng thái/loại/khoảng ngày bắt đầu.
requestSchema.index({ status: 1, type: 1, start_date: 1 });
// Mỗi ca chỉ tối đa MỘT đơn auto-heal pending (idempotency + chống race double-click)
requestSchema.index(
  { source_attendance_id: 1 },
  {
    unique: true,
    name: 'uniq_auto_heal_request_per_shift',
    partialFilterExpression: {
      source_attendance_id: { $type: 'objectId' },
      status: 'pending',
    },
  }
);

module.exports = mongoose.model('Request', requestSchema);
