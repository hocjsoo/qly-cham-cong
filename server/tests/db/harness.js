// tests/db/harness.js — QA-4 (đợt 2): hạ tầng DB thật bằng MongoMemoryReplSet.
//
// Quyết định đã chốt (QA-4a, xem README.md cùng thư mục):
// - KHÔNG gọi connectDB() của prod (db.js trả null khi NODE_ENV=test) — harness tự
//   mongoose.connect() tới URI do MongoMemoryReplSet sinh ra (local/in-process,
//   không thể trỏ tới Atlas prod).
// - Replica set 1 node vì transaction của luồng duyệt đơn cần topology ReplicaSet.
// - mongodb-memory-server được require LAZY trong start(): môi trường chưa cài devDep
//   (đợt chuẩn bị trước unlock) vẫn load được file này mà không vỡ import.

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'et_office_jwt_secret_key_2026_super_secure_test_123456';

const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

const User = require('../../src/models/User');
const Attendance = require('../../src/models/Attendance');
const Request = require('../../src/models/Request');
const LeaveBalance = require('../../src/models/LeaveBalance');
const PayrollTimesheetEntry = require('../../src/models/PayrollTimesheetEntry');
const TimesheetLock = require('../../src/models/TimesheetLock');
const SystemSetting = require('../../src/models/SystemSetting');
const AttendanceAuditLog = require('../../src/models/AttendanceAuditLog');
const Expense = require('../../src/models/Expense');
const Holiday = require('../../src/models/Holiday');
const Notification = require('../../src/models/Notification');

const MODELS = [
  User, Attendance, Request, LeaveBalance, PayrollTimesheetEntry, TimesheetLock,
  SystemSetting, AttendanceAuditLog, Expense, Holiday, Notification,
];

let replSet = null;

async function start() {
  if (replSet) return replSet;
  let MongoMemoryReplSet;
  try {
    ({ MongoMemoryReplSet } = require('mongodb-memory-server'));
  } catch (err) {
    throw new Error(
      'Chưa cài mongodb-memory-server (đợt chuẩn bị QA-4 chưa unlock). ' +
      'Khi lead báo task-1 xong: cd server && npm i -D mongodb-memory-server'
    );
  }
  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  const uri = replSet.getUri('et_qa4_test');
  await mongoose.connect(uri);
  // Unique index là nguồn sự thật của kịch bản b — phải tồn tại TRƯỚC khi seed.
  await Promise.all(MODELS.map((m) => m.syncIndexes().catch((e) => {
    console.error(`[db-harness] syncIndexes ${m.modelName} lỗi:`, e.message);
  })));
  return replSet;
}

async function stop() {
  try { await mongoose.disconnect(); } catch (_) {}
  if (replSet) {
    try { await replSet.stop(); } catch (_) {}
    replSet = null;
  }
}

async function clearDb() {
  for (const m of MODELS) {
    await m.deleteMany({});
  }
}

function signToken(user) {
  // authMiddleware chỉ đọc decoded.userId (middlewares/authMiddleware.js) — ký đúng field đó.
  return jwt.sign(
    { userId: String(user._id), email: user.email, role: user.role },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );
}

// Seed tối thiểu cho 3 luồng tiền. Mỗi kịch bản gọi clearDb() + seedBase() để cô lập.
async function seedBase() {
  const [admin, employee] = await User.create([
    {
      employee_code: 'QA-ADMIN', email: 'qa-admin@et-test.local',
      password_hash: 'qa-seed-not-for-login', full_name: 'QA Admin', role: 'admin', is_active: true,
    },
    {
      employee_code: 'QA-EMP', email: 'qa-emp@et-test.local',
      password_hash: 'qa-seed-not-for-login', full_name: 'QA Employee', role: 'employee', is_active: true,
    },
  ]);
  await SystemSetting.create({
    key: 'global',
    work_start_time: '09:00', work_end_time: '18:30',
    lunch_break_start: '12:30', lunch_break_end: '14:00',
  });
  const balance = await LeaveBalance.create({
    user_id: employee._id, year: 2026, annual_leave_total: 12, annual_leave_used: 3,
  });
  return { admin, employee, balance, adminToken: signToken(admin), employeeToken: signToken(employee) };
}

module.exports = { start, stop, clearDb, seedBase, signToken, MODELS };
