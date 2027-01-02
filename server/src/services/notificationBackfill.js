// services/notificationBackfill.js — Chuyển tiếp thông báo đơn từ sau P0.1
// GET /api/notifications KHÔNG ghi DB; mọi dữ liệu còn thiếu được:
//   (1) chiếu in-memory trong GET (đơn cũ chưa có thông báo vẫn hiện ngay sau nâng cấp),
//   (2) materialize idempotent qua backfill() khi khởi động server / chạy db:backfill-notifications.
// Khóa notification_key (unique partial index) + đối soát title/message của bản ghi legacy
// đảm bảo retry / nhiều instance không tạo thông báo trùng.

const Notification = require('../models/Notification');
const Request = require('../models/Request');
const {
  buildLeaderScopeMap,
  buildBackfillSpecsForRequest,
  isSpecPresent,
  idOf,
} = require('../utils/requestNotifications');

const upsertSpecs = async specs => {
  let inserted = 0;
  for (const spec of specs) {
    try {
      // Dùng collection.updateOne (bỏ qua mongoose timestamps) để giữ nguyên created_at
      // của đơn — khớp 100% với bản ghi chiếu in-memory trong GET.
      const result = await Notification.collection.updateOne(
        { notification_key: spec.notification_key },
        { $setOnInsert: spec },
        { upsert: true }
      );
      if (result.upsertedCount) inserted++;
    } catch (err) {
      // Race giữa 2 instance: unique index chặn trùng, coi như bản ghi đã tồn tại.
      if (err && err.code === 11000) continue;
      console.warn('[notificationBackfill] upsert failed:', err.message);
    }
  }
  return inserted;
};

// Backfill an toàn, chạy lại nhiều lần không đổi dữ liệu.
// Xử lý theo batch có cursor _id để phủ toàn bộ đơn cũ, không giới hạn ở 500 đơn.
const backfillRequestNotifications = async ({ limit = 500, maxBatches = 20 } = {}) => {
  let scanned = 0;
  let insertedTotal = 0;
  let cursor = null;

  for (let batch = 0; batch < maxBatches; batch++) {
    const filter = { notification_synced: { $ne: true } };
    if (cursor) filter._id = { $lt: cursor };
    const requests = await Request.find(filter)
      .sort({ _id: -1 })
      .limit(limit)
      .populate('user_id', 'full_name')
      .lean();
    if (!requests.length) break;

    const scope = await buildLeaderScopeMap();
    const specs = requests.flatMap(r => buildBackfillSpecsForRequest(
      r,
      scope,
      r.notification_synced === false && (r.status === 'approved' || r.status === 'rejected')
        ? r.status
        : null
    ));

    const userIds = [...new Set(specs.map(s => idOf(s.user_id)).filter(Boolean))];
    const existing = userIds.length
      ? await Notification.find({ user_id: { $in: userIds } })
        .select('user_id title message notification_key')
        .lean()
      : [];

    const missing = specs.filter(spec => !isSpecPresent(spec, existing));
    insertedTotal += await upsertSpecs(missing);
    scanned += requests.length;
    if (requests.length < limit) break;
    cursor = requests[requests.length - 1]._id;
  }

  return { scanned, inserted: insertedTotal };
};

// Chiếu in-memory (0 ghi DB) những thông báo đơn chưa được materialize.
// Trả về danh sách đã gộp, sort created_at desc, giới hạn limit — đúng hợp đồng GET.
const projectMissingNotifications = async (user, dbNotifications, limit = 30) => {
  const userId = idOf(user._id);
  const unsynced = { notification_synced: { $ne: true } };
  const conditions = [{ user_id: user._id, ...unsynced }];
  if (user.role === 'admin') {
    conditions.push({ status: 'pending', ...unsynced });
  } else if (user.role === 'leader' || user.role === 'manager') {
    const { isLeaderRole, buildLeaderUserScope } = require('../utils/roleScope');
    if (isLeaderRole(user)) {
      const User = require('../models/User');
      const teamIds = await User.find(buildLeaderUserScope(user, { includeSelf: false })).distinct('_id');
      if (teamIds.length) conditions.push({ status: 'pending', user_id: { $in: teamIds }, ...unsynced });
    }
  }

  const hasUnsynced = await Request.exists({ $or: conditions });
  if (!hasUnsynced) return dbNotifications;

  const requests = await Request.find({ $or: conditions })
    .populate('user_id', 'full_name')
    .sort({ created_at: -1 })
    .limit(limit)
    .lean();
  if (!requests.length) return dbNotifications;

  const scope = await buildLeaderScopeMap();
  const specs = requests
    .flatMap(r => buildBackfillSpecsForRequest(
      r,
      scope,
      r.notification_synced === false && (r.status === 'approved' || r.status === 'rejected')
        ? r.status
        : null
    ))
    .filter(s => idOf(s.user_id) === userId);
  const missing = specs
    .filter(spec => !isSpecPresent(spec, dbNotifications))
    .map(spec => ({ ...spec, _id: `pending:${spec.notification_key}`, read_by: [] }));

  if (!missing.length) return dbNotifications;
  return [...dbNotifications, ...missing]
    .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))
    .slice(0, limit);
};

module.exports = { backfillRequestNotifications, projectMissingNotifications };
