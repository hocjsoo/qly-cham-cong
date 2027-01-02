// utils/requestNotifications.js — Hợp đồng thông báo đơn từ (chuyển tiếp P0.1)
// Dùng chung cho: (1) chiếu in-memory KHÔNG GHI trong GET /api/notifications,
// (2) backfill idempotent khi khởi động / chạy script, (3) luồng tạo & duyệt đơn.
// TITLE/MESSAGE giữ nguyên 100% so với baseline trước khi tách write khỏi polling.

const crypto = require('crypto');
const mongoose = require('mongoose');
const { REQUEST_TYPES } = require('./requestTypes');
const { isLeaderRole, buildLeaderUserScope } = require('./roleScope');
const User = require('../models/User');

const TYPE_LABELS = Object.fromEntries(
  Object.keys(REQUEST_TYPES).map(key => [key, REQUEST_TYPES[key].label])
);

// Bảng nhãn cũ của GET /api/notifications trước P0.1 — GIỮ NGUYÊN để tương đương 100%
// (vd: other = 'Đơn từ', trong khi danh mục hiện hành là 'Khác (K)').
const LEGACY_TYPE_LABELS = {
  late: 'Đi muộn', early_leave: 'Về sớm', forgot_checkout: 'Bổ sung giờ checkout', overtime: 'Tăng ca',
  business_trip: 'Công tác trong nước', foreign_trip: 'Công tác nước ngoài', wfh: 'Work from home',
  sick_leave: 'Nghỉ ốm', annual_leave: 'Nghỉ phép', unpaid_leave: 'Nghỉ không lương',
  special_leave: 'Nghỉ Hỷ/Tang/Việc riêng', maternity_leave: 'Thai sản/Khám thai/Dưỡng sức',
  compensatory_leave: 'Đổi ca/Nghỉ bù', night_shift: 'Đăng ký ca đêm',
  vehicle_update: 'Đổi thông tin gửi xe', other: 'Đơn từ',
};

const idOf = value => String(value?._id || value || '');
const typeLabel = type => TYPE_LABELS[type] || 'Đơn từ';
const legacyTypeLabel = type => LEGACY_TYPE_LABELS[type] || 'Đơn từ';
const keyHash = text => crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);

const makeSpec = ({ notification_key, user_id, title, message, created_at }) => {
  const rawUserId = user_id?._id || user_id;
  return {
    notification_key,
    user_id: typeof rawUserId === 'string' && mongoose.isValidObjectId(rawUserId)
      ? new mongoose.Types.ObjectId(rawUserId)
      : rawUserId,
    title,
    message,
    type: 'request',
    link: '/requests',
    is_read: false,
    created_at: created_at || new Date(),
  };
};

// --- Baseline cũ (trước P0.1): do GET /api/notifications upsert từ Request ---
const buildLegacyOwnerSpec = request => {
  const ownerId = request.user_id?._id || request.user_id;
  const status = request.status;
  const title = status === 'approved' ? '✅ Đơn của bạn đã được duyệt'
    : status === 'rejected' ? '❌ Đơn của bạn bị từ chối'
    : '📝 Đã gửi đơn thành công';
  const label = legacyTypeLabel(request.type);
  const message = status === 'approved' ? `Đơn "${label}" ngày ${request.start_date} đã được duyệt!`
    : status === 'rejected' ? `Đơn "${label}" ngày ${request.start_date} bị từ chối. Lý do: "${request.reviewer_note || ''}"`
    : `Đơn "${label}" ngày ${request.start_date} đã được gửi thành công và đang chờ duyệt.`;
  return makeSpec({
    notification_key: `legacy:owner:${idOf(request._id)}:${status}:${keyHash(title + '\0' + message)}`,
    user_id: ownerId,
    title,
    message,
    created_at: request.created_at,
  });
};

const buildLegacyReviewerSpec = (request, actorId) => {
  const senderName = request.user_id?.full_name || 'Nhân viên';
  const title = `📝 Đơn từ mới cần duyệt: ${senderName}`;
  const message = `${senderName} vừa gửi đơn "${legacyTypeLabel(request.type)}" ngày ${request.start_date}. Lý do: "${request.reason}"`;
  return makeSpec({
    notification_key: `legacy:reviewer:${idOf(request._id)}:${idOf(actorId)}`,
    user_id: actorId,
    title,
    message,
    created_at: request.created_at,
  });
};

// Chiếu thông báo legacy mà actor (req.user) có quyền nhận từ 1 đơn.
// Kiểm tra phạm vi người nhận đúng baseline: admin thấy mọi đơn pending;
// leader chỉ thấy đơn pending của người trong phạm vi quản lý (buildLeaderUserScope).
const buildLegacySpecsForActor = (request, actor, teamUserIds = []) => {
  const specs = [];
  const actorId = idOf(actor._id);
  const ownerId = idOf(request.user_id?._id || request.user_id);

  if (ownerId && ownerId === actorId) {
    specs.push(buildLegacyOwnerSpec(request));
  } else if (request.status === 'pending' && (actor.role === 'admin' || isLeaderRole(actor))) {
    const inScope = actor.role === 'admin' || teamUserIds.includes(ownerId);
    if (inScope) specs.push(buildLegacyReviewerSpec(request, actorId));
  }
  return specs;
};

// --- Luồng v2 (tạo/duyệt/từ chối/hoàn tác): khóa xác định để retry không trùng ---
const buildV2ReviewerSpecs = (request, sender, reviewers) => {
  const senderName = sender?.full_name || 'Nhân viên';
  return (reviewers || []).map(reviewer => makeSpec({
    notification_key: `v2:reviewer:${idOf(request._id)}:${idOf(reviewer._id)}`,
    user_id: reviewer._id,
    title: `📝 Đơn mới từ ${senderName}`,
    message: request.type === 'vehicle_update'
      ? `${senderName} vừa gửi đơn "Đổi thông tin gửi xe". Nơi gửi: ${request.proposed_parking_location || '17T10'}`
      : `${senderName} vừa gửi đơn "${typeLabel(request.type)}" ngày ${request.start_date}. Lý do: "${request.reason}"`,
    created_at: request.created_at,
  }));
};

const buildV2OwnerSubmittedSpec = (request) => makeSpec({
  notification_key: `v2:owner:submitted:${idOf(request._id)}`,
  user_id: request.user_id,
  title: 'Đã gửi đơn thành công',
  message: `Đơn "${typeLabel(request.type)}" ngày ${request.start_date} của bạn đã được gửi và đang chờ duyệt.`,
  created_at: request.created_at,
});

const buildV2PostCommitSpec = (request, action, reviewerNote) => {
  const id = idOf(request._id);
  if (action === 'approved') {
    return makeSpec({
      notification_key: `v2:owner:approved:${id}`,
      user_id: request.user_id,
      title: '✅ Đơn của bạn đã được duyệt!',
      message: `Đơn ${typeLabel(request.type)} ngày ${request.start_date} đã được duyệt!`,
    });
  }
  if (action === 'rejected') {
    return makeSpec({
      notification_key: `v2:owner:rejected:${id}`,
      user_id: request.user_id,
      title: '❌ Đơn của bạn bị từ chối',
      message: `Đơn ${typeLabel(request.type)} ngày ${request.start_date} đã bị từ chối. Lý do: ${reviewerNote || ''}`,
    });
  }
  if (action === 'reverted') {
    return makeSpec({
      notification_key: `v2:owner:reverted:${id}`,
      user_id: request.user_id,
      title: '🔄 Đơn đã được chuyển về Chờ duyệt',
      message: `Đơn ${typeLabel(request.type)} ngày ${request.start_date} đã được quản lý chuyển về trạng thái Chờ duyệt để xem xét lại.`,
    });
  }
  return null;
};

//existing notification (kể cả bản ghi cũ không có notification_key) đã khớp spec này chưa?
const isSpecPresent = (spec, existing = []) => existing.some(n => {
  if (idOf(n.user_id) !== idOf(spec.user_id)) return false;
  if (n.notification_key && n.notification_key === spec.notification_key) return true;
  if (n.title !== spec.title) return false;
  // Baseline reviewer upsert chỉ lọc theo title; owner lọc theo title + message.
  return spec.notification_key.startsWith('legacy:reviewer:') || n.message === spec.message;
});

// Tra cứu danh sách user_id thuộc phạm vi quản lý của từng leader (1 truy vấn/leader).
const buildLeaderScopeMap = async () => {
  const reviewers = await User.find({
    $or: [{ role: 'admin' }, { role: { $in: ['leader', 'manager'] } }],
  }).select('_id role manager_id department_id department_ids');

  const scopeMap = new Map();
  for (const reviewer of reviewers) {
    if (reviewer.role === 'admin') {
      scopeMap.set(idOf(reviewer._id), null); // null = mọi đơn pending
    } else if (isLeaderRole(reviewer)) {
      const ids = await User.find(buildLeaderUserScope(reviewer, { includeSelf: false })).distinct('_id');
      scopeMap.set(idOf(reviewer._id), new Set(ids.map(idOf)));
    }
  }
  return { reviewers, scopeMap };
};

// Tất cả spec cần có cho 1 đơn (dùng bởi backfill).
// - Đơn legacy (không có notification_synced): chiếu đúng baseline GET cũ.
// - Đơn v2 (notification_synced = false do gửi thông báo thất bại): khôi phục đúng spec v2.
const buildBackfillSpecsForRequest = (request, { reviewers, scopeMap }, postCommitAction = null) => {
  const ownerId = idOf(request.user_id?._id || request.user_id);
  if (request.notification_synced === false) {
    // Luồng v2: forgot_checkout chỉ gửi Admin (không gửi Leader).
    const eligibleReviewers = request.type === 'forgot_checkout'
      ? reviewers.filter(r => r.role === 'admin')
      : reviewers;
    const specs = [...buildV2ReviewerSpecs(request, request.user_id, eligibleReviewers), buildV2OwnerSubmittedSpec(request)];
    if (postCommitAction) {
      const extra = buildV2PostCommitSpec(request, postCommitAction);
      if (extra) specs.push(extra);
    }
    return specs;
  }
  // Legacy: chỉ backfill khi notification_synced chưa được đánh dấu (đơn trước nâng cấp)
  if (request.notification_synced) return [];
  const specs = [buildLegacyOwnerSpec(request)];
  if (request.status === 'pending') {
    for (const reviewer of reviewers) {
      const scope = scopeMap.get(idOf(reviewer._id));
      if (scope === null || (scope && scope.has(ownerId))) {
        specs.push(buildLegacyReviewerSpec(request, reviewer._id));
      }
    }
  }
  return specs;
};

module.exports = {
  TYPE_LABELS,
  idOf,
  buildLegacySpecsForActor,
  buildV2ReviewerSpecs,
  buildV2OwnerSubmittedSpec,
  buildV2PostCommitSpec,
  buildLeaderScopeMap,
  buildBackfillSpecsForRequest,
  isSpecPresent,
};
