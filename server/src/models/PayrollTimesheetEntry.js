// models/PayrollTimesheetEntry.js — Giờ công T1–T5 đã được Admin xác nhận cho từng ngày
// Giá trị hiệu lực của 1 ngày = entry (từng trường không null) nếu có, ngược lại là số gợi ý tự động.
const mongoose = require('mongoose');

const payrollTimesheetEntrySchema = new mongoose.Schema(
  {
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    date: {
      type: String, // Format YYYY-MM-DD (ngày check-in theo múi giờ Asia/Ho_Chi_Minh)
      required: true,
    },
    t1: { type: Number, default: null },
    t2: { type: Number, default: null },
    t3: { type: Number, default: null },
    t4: { type: Number, default: null },
    t5: { type: Number, default: null },
    wfh_credit: { type: Number, default: null },
    // OP-3: T1/T5 đóng băng tại thời điểm chốt tháng (toggleLock); tháng đã khóa
    // đọc hai trường này nếu không null, bỏ qua khi tháng mở khóa.
    frozen_t1: { type: Number, default: null },
    frozen_t5: { type: Number, default: null },
    note: { type: String, default: '', maxlength: 500 },
    updated_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updated_by_name: { type: String, default: null },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } }
);

// Ràng buộc DB: mỗi nhân sự chỉ 1 bản ghi xác nhận/ngày
payrollTimesheetEntrySchema.index({ user_id: 1, date: 1 }, { unique: true });
payrollTimesheetEntrySchema.index({ date: 1 });

module.exports = mongoose.model('PayrollTimesheetEntry', payrollTimesheetEntrySchema);
