// models/Notification.js — Schema Thông báo hệ thống
const mongoose = require('mongoose');

const notificationSchema = new mongoose.Schema(
  {
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null, // null = Thông báo chung toàn công ty (Broadcast)
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    message: {
      type: String,
      required: true,
    },
    type: {
      type: String,
      enum: ['system', 'request', 'attendance', 'announcement'],
      default: 'system',
    },
    link: {
      type: String,
      default: null,
    },
    is_read: {
      type: Boolean,
      default: false,
    },
    read_by: [{
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    }],
    expires_at: {
      type: Date,
      default: null,
    },
    // Khóa xác định cho backfill/retry (chỉ dùng nội bộ, không trả về client).
    notification_key: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

notificationSchema.index({ user_id: 1, is_read: 1, created_at: -1 });
// GET /api/notifications lọc theo user/broadcast rồi sort created_at desc, limit 30.
notificationSchema.index({ user_id: 1, created_at: -1 });
// unique partial index: upsert theo notification_key an toàn trên nhiều instance,
// không ảnh hưởng các thông báo cũ không có key.
notificationSchema.index(
  { notification_key: 1 },
  {
    unique: true,
    partialFilterExpression: { notification_key: { $type: 'string' } },
    name: 'uniq_notification_key',
  }
);

module.exports = mongoose.model('Notification', notificationSchema);
