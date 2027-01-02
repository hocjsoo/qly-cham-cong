// server/src/database/ensureIndexes.js
// Tạo index online cho MongoDB Atlas KHÔNG downtime, KHÔNG drop index cũ.
// Chạy thủ công sau khi deploy: cd server && npm run db:indexes

require('dotenv').config();
const connectDB = require('./db');
const { backfillRequestNotifications } = require('../services/notificationBackfill');

// Bắt buộc require để Mongoose đăng ký đầy đủ schema/index trước khi createIndexes.
const MODELS = [
  require('../models/Attendance'),
  require('../models/AttendanceAuditLog'),
  require('../models/User'),
  require('../models/Expense'),
  require('../models/Request'),
  require('../models/TimesheetLock'),
  require('../models/Holiday'),
  require('../models/Notification'),
];

async function main() {
  const conn = await connectDB();
  if (!conn) {
    console.error('❌ Không thể kết nối DB (NODE_ENV=test hoặc thiếu MONGODB_URI).');
    process.exit(1);
  }

  for (const Model of MODELS) {
    // createIndexes() chỉ thêm index còn thiếu; MongoDB 4.2+ xây dựng online trên Atlas.
    const created = await Model.createIndexes();
    const existing = await Model.collection.indexes();
    console.log(`✅ ${Model.modelName}: ${existing.length} index (${created.join(', ') || 'đã đầy đủ'})`);
  }

  console.log('🎉 Hoàn tất đảm bảo index — không có index nào bị xóa.');

  // Chuyển tiếp P0.1: materialize thông báo cho đơn cũ / đơn gửi thông báo thất bại (idempotent).
  const backfill = await backfillRequestNotifications();
  console.log(`✅ Backfill thông báo đơn từ: scanned=${backfill.scanned}, inserted=${backfill.inserted}`);

  await conn.disconnect();
}

main().catch(async (err) => {
  console.error('❌ Lỗi tạo index:', err.message);
  try { await require('mongoose').disconnect(); } catch (_) {}
  process.exit(1);
});
