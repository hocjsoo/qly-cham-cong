// server/src/database/backfillNotifications.js
// Chạy thủ công sau nâng cấp để materialize thông báo cho đơn cũ / đơn gửi thông báo thất bại.
// Idempotent: chạy lại nhiều lần không tạo trùng. GET /api/notifications vẫn read-only.
//   cd server && npm run db:backfill-notifications

require('dotenv').config();
const connectDB = require('./db');
const { backfillRequestNotifications } = require('../services/notificationBackfill');

async function main() {
  const conn = await connectDB();
  if (!conn) {
    console.error('❌ Không thể kết nối DB (NODE_ENV=test hoặc thiếu MONGODB_URI).');
    process.exit(1);
  }

  const result = await backfillRequestNotifications();
  console.log(`✅ Backfill thông báo đơn từ: scanned=${result.scanned}, inserted=${result.inserted}`);
  await conn.disconnect();
}

main().catch(async (err) => {
  console.error('❌ Lỗi backfill thông báo:', err.message);
  try { await require('mongoose').disconnect(); } catch (_) {}
  process.exit(1);
});
