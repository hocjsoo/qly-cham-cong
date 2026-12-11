// server/src/controllers/expenseController.js
// Quản lý Bảng Tổng Hợp Chi Tiêu & Hoàn Ứng Công Ty — CRUD, Duyệt chi, Hoàn tiền, Thống kê KPI

const Expense = require('../models/Expense');
const User = require('../models/User');
const Notification = require('../models/Notification');
const { logAction } = require('../utils/auditLogger');
const { escapeRegex, asString } = require('../utils/inputGuards');
const {
  isLeaderRole,
  getDepartmentIds,
  buildLeaderUserScope,
  combineUserFilters,
  canManageUserId,
} = require('../utils/roleScope');

const formatVND = (num) => {
  return new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(num || 0);
};

// GET /api/expenses — Lấy danh sách chi tiêu kèm bộ lọc & thống kê KPI
const getExpenses = async (req, res) => {
  try {
    const { user_id, approval_status, payment_status, has_vat, month, year, search } = req.query;
    // BE2-2: field vào filter phải là string; object ({$gt:''}) -> 400 thay vì match-all/500
    for (const [fieldName, fieldValue] of [['user_id', user_id], ['approval_status', approval_status], ['payment_status', payment_status], ['search', search]]) {
      if (fieldValue !== undefined && asString(fieldValue) === null) {
        return res.status(400).json({ error: `Tham số ${fieldName} không hợp lệ.` });
      }
    }
    const requestedFilter = {};

    if (user_id && user_id !== 'all') {
      requestedFilter.user_id = user_id;
    }

    if (approval_status && approval_status !== 'all') {
      requestedFilter.approval_status = approval_status;
    }

    if (payment_status && payment_status !== 'all') {
      requestedFilter.payment_status = payment_status;
    }

    if (has_vat !== undefined && has_vat !== 'all') {
      requestedFilter.has_vat_invoice = has_vat === 'true' || has_vat === true;
    }

    if (month && month !== 'all') {
      const targetYear = year || new Date().getFullYear();
      const monthStr = String(month).padStart(2, '0');
      requestedFilter.date = { $regex: `^${escapeRegex(targetYear)}-${escapeRegex(monthStr)}` };
    } else if (year && year !== 'all') {
      requestedFilter.date = { $regex: `^${escapeRegex(year)}-` };
    }

    if (search && search.trim()) {
      requestedFilter.description = { $regex: escapeRegex(search.trim()), $options: 'i' };
    }

    const filter = requestedFilter;

    const isExport = req.query.export === 'true' || req.query.export === true;
    const hasPagination = !isExport && (req.query.page !== undefined || req.query.limit !== undefined);
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = hasPagination ? Math.min(Math.max(1, parseInt(req.query.limit, 10) || 50), 500) : 0;
    const skip = hasPagination ? (page - 1) * limit : 0;

    // Export mode: tối giản projection, bỏ toàn bộ populate dữ liệu hiển thị & capability
    const exportSelectFields = '_id user_id date description amount has_vat_invoice notes approval_status approved_at rejection_reason payment_status paid_at payment_note advanced_by paid_to_staff paid_to_staff_at created_at';
    // Normal mode: đầy đủ trường để hiển thị card, lightbox và capability buttons
    const normalSelectFields = '_id user_id date description amount has_vat_invoice receipt_url notes approval_status approved_by approved_at rejection_reason payment_status paid_by paid_at payment_note advanced_by paid_to_staff paid_to_staff_at created_at';
    const selectFields = isExport ? exportSelectFields : normalSelectFields;

    let query = Expense.find(filter).select(selectFields);

    if (!isExport) {
      // Populate thông tin người chi, người ứng, người duyệt & người hoàn ứng chỉ cần cho giao diện card/table, không cần cho CSV export
      query = query
        .populate('user_id', '_id full_name employee_code department_name avatar_url bank_name bank_account branch')
        .populate('advanced_by', '_id full_name employee_code avatar_url bank_name bank_account branch')
        .populate('approved_by', '_id full_name')
        .populate('paid_by', '_id full_name');
    }

    query = query.sort({ date: -1, created_at: -1 });

    if (hasPagination) {
      query = query.skip(skip).limit(limit);
    }

    // countDocuments không cần thiết khi export (không phân trang)
    const [expenses, totalFilteredCount] = await Promise.all([
      query.lean(),
      isExport ? Promise.resolve(0) : Expense.countDocuments(filter),
    ]);

    const isAdmin = req.user.role === 'admin';
    const isLeader = isLeaderRole(req.user);
    const currentUserIdStr = String(req.user._id);

    let expenseDtos;

    if (isExport) {
      // Export mode: không tính capability, không cần User.find scope, trả raw DTO
      expenseDtos = expenses.map(exp => ({ ...exp }));
    } else {
      // Normal mode: tính đầy đủ capability để điều khiển nút giao diện
      let managedSubordinateIds = new Set();
      if (isLeader && !isAdmin) {
        const managedSubordinates = await User.find(
          buildLeaderUserScope(req.user, { includeSelf: false, excludeAdmins: true })
        ).select('_id').lean();
        managedSubordinateIds = new Set(managedSubordinates.map(u => String(u._id)));
      }

      expenseDtos = expenses.map(exp => {
        const ownerId = String(exp.user_id?._id || exp.user_id || '');
        const isOwner = ownerId === currentUserIdStr;
        const isSubordinate = isLeader && managedSubordinateIds.has(ownerId);
        const isPending = exp.approval_status === 'pending';
        const isApproved = exp.approval_status === 'approved';

        const canApprove = (isAdmin || isSubordinate) && isPending;
        const canDelete = isAdmin || ((isOwner || isSubordinate) && isPending);
        const canToggleVat = isAdmin || ((isOwner || isSubordinate) && isPending);
        const canMarkPaid = isAdmin && isApproved;
        const canManage = canApprove || canDelete || canToggleVat || canMarkPaid;
        const canToggleStaffPaid = isAdmin || isLeader || isOwner || (exp.advanced_by && String(exp.advanced_by._id || exp.advanced_by) === currentUserIdStr);
        const canChangeAdvancer = isAdmin || isLeader;

        return {
          ...exp,
          can_approve: canApprove,
          can_delete: canDelete,
          can_toggle_vat: canToggleVat,
          can_mark_paid: canMarkPaid,
          can_manage: canManage,
          can_toggle_staff_paid: canToggleStaffPaid,
          can_change_advancer: canChangeAdvancer,
        };
      });
    }

    // Tính toán KPIs chỉ khi xem giao diện (bỏ qua khi export để tối ưu hiệu năng)
    let totalApprovedAmount = 0;
    let totalPendingAmount = 0;
    let totalPendingCount = 0;
    let totalUnpaidAmount = 0;
    let totalPaidAmount = 0;
    let myTotalApproved = 0;
    let myTotalUnpaid = 0;

    if (!isExport) {
      let summaryDateFilter = {};
      if (month && month !== 'all') {
        const targetYear = year || new Date().getFullYear();
        const monthStr = String(month).padStart(2, '0');
        summaryDateFilter.date = { $regex: `^${escapeRegex(targetYear)}-${escapeRegex(monthStr)}` };
      } else if (year && year !== 'all') {
        summaryDateFilter.date = { $regex: `^${escapeRegex(year)}-` };
      }

      if (user_id && user_id !== 'all') {
        summaryDateFilter.user_id = user_id;
      }

      const allExpenses = await Expense.find(summaryDateFilter)
        .select('user_id amount approval_status payment_status date')
        .lean();

      allExpenses.forEach(exp => {
        const isMine = String(exp.user_id) === currentUserIdStr;

        if (exp.approval_status === 'approved') {
          totalApprovedAmount += exp.amount || 0;
          if (exp.payment_status === 'paid') {
            totalPaidAmount += exp.amount || 0;
          } else {
            totalUnpaidAmount += exp.amount || 0;
          }

          if (isMine) {
            myTotalApproved += exp.amount || 0;
            if (exp.payment_status !== 'paid') {
              myTotalUnpaid += exp.amount || 0;
            }
          }
        } else if (exp.approval_status === 'pending') {
          totalPendingAmount += exp.amount || 0;
          totalPendingCount += 1;
        }
      });
    }

    const exportCount = expenses.length;
    res.json({
      expenses: expenseDtos,
      summary: {
        totalApprovedAmount,
        totalPendingAmount,
        totalPendingCount,
        totalUnpaidAmount,
        totalPaidAmount,
        myTotalApproved,
        myTotalUnpaid,
        totalCount: isExport ? exportCount : totalFilteredCount,
        page: hasPagination ? page : 1,
        limit: hasPagination ? limit : exportCount,
        totalPages: hasPagination ? (Math.ceil(totalFilteredCount / limit) || 1) : 1,
      }
    });
  } catch (error) {
    console.error('GetExpenses error:', error);
    res.status(500).json({ error: 'Lỗi lấy danh sách chi tiêu.' });
  }
};

// POST /api/expenses — Nhân viên báo cáo khoản chi mới
const createExpense = async (req, res) => {
  try {
    const { date, description, amount, has_vat_invoice, receipt_url, notes, advanced_by, paid_to_staff } = req.body;

    // BE2-2: field dạng chuỗi phải là string thật; object -> 400 thay vì 500 khi .trim()
    if ((date !== undefined && typeof date !== 'string')
      || (description !== undefined && typeof description !== 'string')
      || (notes != null && typeof notes !== 'string')
      || (receipt_url != null && typeof receipt_url !== 'string')
      || (advanced_by != null && typeof advanced_by !== 'string')) {
      return res.status(400).json({ error: 'Dữ liệu gửi lên không hợp lệ.' });
    }

    if (!date || !description || amount === undefined || amount === null) {
      return res.status(400).json({ error: 'Vui lòng nhập đầy đủ ngày giao dịch, mô tả và số tiền.' });
    }

    const numAmount = Number(amount);
    if (isNaN(numAmount) || numAmount <= 0) {
      return res.status(400).json({ error: 'Số tiền chi phải là số dương lớn hơn 0.' });
    }

    // SE-8: employee tự tạo không được tự đặt người ứng/đã trả người chi; chỉ admin/leader tạo thay mới được đặt
    const canSetOnBehalf = req.user.role === 'admin' || isLeaderRole(req.user);

    const expense = await Expense.create({
      user_id: req.user._id,
      date: date.trim(),
      description: description.trim(),
      amount: numAmount,
      has_vat_invoice: Boolean(has_vat_invoice),
      receipt_url: receipt_url || null,
      notes: notes ? notes.trim() : null,
      approval_status: 'pending',
      payment_status: 'unpaid',
      advanced_by: canSetOnBehalf ? (advanced_by || null) : null,
      paid_to_staff: canSetOnBehalf ? Boolean(paid_to_staff) : false,
      paid_to_staff_at: canSetOnBehalf && paid_to_staff ? new Date() : null,
    });

    // Thông báo cho Admin và Leader trực tiếp quản lý người gửi.
    const employeeDepartmentIds = getDepartmentIds(req.user);
    const leaderRelationships = [];
    if (req.user.manager_id) leaderRelationships.push({ _id: req.user.manager_id });
    if (employeeDepartmentIds.length > 0) {
      leaderRelationships.push(
        { department_ids: { $in: employeeDepartmentIds } },
        { department_id: { $in: employeeDepartmentIds } }
      );
    }
    const reviewerConditions = [{ role: 'admin' }];
    if (leaderRelationships.length > 0) {
      reviewerConditions.push({
        role: { $in: ['leader', 'manager'] },
        $or: leaderRelationships,
      });
    }
    const admins = await User.find({
      is_active: { $ne: false },
      $or: reviewerConditions,
    }).select('_id');
    for (const admin of admins) {
      if (String(admin._id) !== String(req.user._id)) {
        await Notification.create({
          user_id: admin._id,
          title: '💵 Yêu cầu hoàn ứng / Chi tiêu mới',
          message: `${req.user.full_name} đã báo cáo khoản chi "${description.trim()}" (${formatVND(numAmount)}).`,
          type: 'request',
          link: '/expenses',
        }).catch(() => {});
      }
    }

    logAction({
      performed_by: req.user._id,
      action: 'EXPENSE_CREATED',
      target_model: 'Expense',
      target_id: expense._id,
      description: `Báo cáo chi tiêu: ${description} (${formatVND(numAmount)})`,
      req,
    });

    res.status(201).json({
      message: 'Đã gửi báo cáo chi tiêu thành công! 💵',
      expense,
    });
  } catch (error) {
    console.error('CreateExpense error:', error);
    res.status(500).json({ error: 'Lỗi tạo báo cáo chi tiêu.' });
  }
};

// PUT /api/expenses/:id — Sửa thông tin khoản chi
const updateExpense = async (req, res) => {
  try {
    const { id } = req.params;
    const { date, description, amount, has_vat_invoice, receipt_url, notes, advanced_by, paid_to_staff } = req.body;

    // BE2-2: field dạng chuỗi phải là string thật; object -> 400 thay vì 500 khi .trim()
    if ((date !== undefined && typeof date !== 'string')
      || (description !== undefined && typeof description !== 'string')
      || (notes != null && typeof notes !== 'string')
      || (receipt_url != null && typeof receipt_url !== 'string')
      || (advanced_by != null && typeof advanced_by !== 'string')) {
      return res.status(400).json({ error: 'Dữ liệu gửi lên không hợp lệ.' });
    }

    const expense = await Expense.findById(id);
    if (!expense) return res.status(404).json({ error: 'Không tìm thấy khoản chi tiêu.' });

    const isAdmin = req.user.role === 'admin';
    const isLeader = isLeaderRole(req.user);
    const isOwner = String(expense.user_id) === String(req.user._id);

    if (!isAdmin && expense.approval_status !== 'pending') {
      return res.status(400).json({ error: 'Không thể sửa khoản chi đã được phê duyệt hoặc thanh toán.' });
    }
    if (!isOwner && !isAdmin) {
      const canManage = isLeader && await canManageUserId(req.user, expense.user_id);
      if (!canManage) {
        return res.status(403).json({ error: 'Bạn không có quyền sửa khoản chi này.' });
      }
    }

    if (date !== undefined) expense.date = date.trim();
    if (description !== undefined) expense.description = description.trim();
    if (amount !== undefined) {
      const numAmount = Number(amount);
      if (isNaN(numAmount) || numAmount <= 0) {
        return res.status(400).json({ error: 'Số tiền chi phải là số dương lớn hơn 0.' });
      }
      expense.amount = numAmount;
    }
    if (has_vat_invoice !== undefined) expense.has_vat_invoice = Boolean(has_vat_invoice);
    if (receipt_url !== undefined) expense.receipt_url = receipt_url;
    if (notes !== undefined) expense.notes = notes ? notes.trim() : null;
    // SE-8: cùng strip như createExpense — employee sửa khoản của mình không được tự đặt người ứng/trạng thái đã trả
    const canSetOnBehalf = isAdmin || isLeader;
    if (advanced_by !== undefined && canSetOnBehalf) expense.advanced_by = advanced_by || null;
    if (paid_to_staff !== undefined && canSetOnBehalf) {
      expense.paid_to_staff = Boolean(paid_to_staff);
      expense.paid_to_staff_at = Boolean(paid_to_staff) ? (expense.paid_to_staff_at || new Date()) : null;
    }

    await expense.save();

    res.json({ message: 'Đã cập nhật khoản chi tiêu thành công! ✅', expense });
  } catch (error) {
    console.error('UpdateExpense error:', error);
    res.status(500).json({ error: 'Lỗi cập nhật khoản chi tiêu.' });
  }
};

// DELETE /api/expenses/:id — Xóa khoản chi tiêu
const deleteExpense = async (req, res) => {
  try {
    const { id } = req.params;
    const expense = await Expense.findById(id);
    if (!expense) return res.status(404).json({ error: 'Không tìm thấy khoản chi tiêu.' });

    const isAdmin = req.user.role === 'admin';
    const isLeader = isLeaderRole(req.user);
    const isOwner = String(expense.user_id) === String(req.user._id);

    if (!isAdmin && expense.approval_status !== 'pending') {
      return res.status(400).json({ error: 'Không thể xóa khoản chi đã được phê duyệt hoặc thanh toán.' });
    }
    if (!isOwner && !isAdmin) {
      const canManage = isLeader && await canManageUserId(req.user, expense.user_id);
      if (!canManage) {
        return res.status(403).json({ error: 'Bạn không có quyền xóa khoản chi này.' });
      }
    }

    await Expense.findByIdAndDelete(id);

    res.json({ message: 'Đã xóa khoản chi tiêu thành công.' });
  } catch (error) {
    console.error('DeleteExpense error:', error);
    res.status(500).json({ error: 'Lỗi xóa khoản chi tiêu.' });
  }
};

// PUT /api/expenses/:id/approve — Phê duyệt hoặc từ chối chi tiêu (Admin/Leader)
const approveExpense = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, rejection_reason } = req.body; // 'approved' | 'rejected'

    if (!['approved', 'rejected'].includes(status)) {
      return res.status(400).json({ error: 'Trạng thái duyệt không hợp lệ.' });
    }
    // BE2-2/F4: rejection_reason phải là string (hoặc vắng/null); object -> 400 thay vì crash .trim()
    if (rejection_reason != null && typeof rejection_reason !== 'string') {
      return res.status(400).json({ error: 'Lý do từ chối không hợp lệ.' });
    }

    const expense = await Expense.findById(id).populate('user_id', 'full_name');
    if (!expense) return res.status(404).json({ error: 'Không tìm thấy khoản chi tiêu.' });
    if (expense.payment_status === 'paid') {
      return res.status(400).json({ error: 'Khoản chi đã hoàn ứng. Hãy chuyển về chưa hoàn ứng trước khi thay đổi kết quả duyệt.' });
    }

    if (isLeaderRole(req.user) && !(await canManageUserId(req.user, expense.user_id?._id || expense.user_id))) {
      return res.status(403).json({ error: 'Bạn chỉ được duyệt khoản chi của nhân sự thuộc nhóm mình quản lý.' });
    }

    expense.approval_status = status;
    expense.approved_by = req.user._id;
    expense.approved_at = new Date();
    if (status === 'rejected') {
      expense.rejection_reason = rejection_reason ? rejection_reason.trim() : 'Từ chối duyệt chi';
    } else {
      expense.rejection_reason = null;
    }

    await expense.save();

    // Gửi thông báo cho nhân viên
    await Notification.create({
      user_id: expense.user_id._id,
      title: status === 'approved' ? '✅ Khoản chi tiêu đã được duyệt' : '❌ Khoản chi tiêu bị từ chối',
      message: status === 'approved'
        ? `Khoản chi "${expense.description}" (${formatVND(expense.amount)}) đã được duyệt!`
        : `Khoản chi "${expense.description}" (${formatVND(expense.amount)}) bị từ chối: ${expense.rejection_reason}`,
      type: 'request',
      link: '/expenses',
    }).catch(() => {});

    logAction({
      performed_by: req.user._id,
      action: status === 'approved' ? 'EXPENSE_APPROVED' : 'EXPENSE_REJECTED',
      target_model: 'Expense',
      target_id: expense._id,
      description: `${status === 'approved' ? 'Duyệt chi' : 'Từ chối chi'}: ${expense.description} (${formatVND(expense.amount)})`,
      req,
    });

    res.json({
      message: status === 'approved' ? 'Đã duyệt khoản chi tiêu thành công! ✅' : 'Đã từ chối khoản chi tiêu.',
      expense
    });
  } catch (error) {
    console.error('ApproveExpense error:', error);
    res.status(500).json({ error: 'Lỗi duyệt khoản chi tiêu.' });
  }
};

// PUT /api/expenses/:id/pay — Xác nhận đã chi trả / hoàn ứng tiền cho nhân viên (Admin only)
const markAsPaid = async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Chỉ Admin mới có quyền xác nhận hoàn ứng.' });
    }

    const { id } = req.params;
    const { payment_status = 'paid', payment_note, paid_from_fund } = req.body; // 'paid' | 'unpaid'
    if (!['paid', 'unpaid'].includes(payment_status)) {
      return res.status(400).json({ error: 'Trạng thái hoàn ứng không hợp lệ.' });
    }
    // SE-9b cùng lớp F4: payment_note object -> 400 thay vì crash .trim() khi đánh dấu đã trả
    if (payment_note != null && typeof payment_note !== 'string') {
      return res.status(400).json({ error: 'Ghi chú thanh toán không hợp lệ.' });
    }

    const expense = await Expense.findById(id).populate('user_id', 'full_name');
    if (!expense) return res.status(404).json({ error: 'Không tìm thấy khoản chi tiêu.' });
    if (payment_status === 'paid' && expense.approval_status !== 'approved') {
      return res.status(400).json({ error: 'Chỉ được hoàn ứng sau khi khoản chi đã được phê duyệt.' });
    }

    expense.payment_status = payment_status;
    if (payment_status === 'paid') {
      expense.paid_by = req.user._id;
      expense.paid_at = new Date();
      expense.payment_note = payment_note ? payment_note.trim() : 'Đã thanh toán / chuyển khoản';
      expense.paid_from_fund = paid_from_fund !== undefined ? Boolean(paid_from_fund) : true;
    } else {
      expense.paid_by = null;
      expense.paid_at = null;
      expense.payment_note = null;
      expense.paid_from_fund = false;
      expense.fund_id = null;
    }

    await expense.save();

    // Gửi thông báo cho nhân viên khi thanh toán
    if (payment_status === 'paid') {
      await Notification.create({
        user_id: expense.user_id._id,
        title: '💳 Đã hoàn ứng tiền chi tiêu',
        message: `Khoản chi "${expense.description}" (${formatVND(expense.amount)}) đã được hoàn trả! Vui lòng kiểm tra tài khoản.`,
        type: 'request',
        link: '/expenses',
      }).catch(() => {});
    }

    logAction({
      performed_by: req.user._id,
      action: payment_status === 'paid' ? 'EXPENSE_PAID' : 'EXPENSE_UNPAID',
      target_model: 'Expense',
      target_id: expense._id,
      description: `Đổi trạng thái thanh toán khoản chi: ${expense.description} (${formatVND(expense.amount)}) -> ${payment_status}`,
      req,
    });

    res.json({
      message: payment_status === 'paid' ? 'Đã xác nhận thanh toán hoàn ứng thành công! 💳' : 'Đã chuyển về trạng thái chưa trả tiền.',
      expense
    });
  } catch (error) {
    console.error('MarkAsPaid error:', error);
    res.status(500).json({ error: 'Lỗi cập nhật trạng thái chi trả.' });
  }
};

// PUT /api/expenses/:id/vat — Bật/tắt nhanh trạng thái hóa đơn VAT
const toggleVat = async (req, res) => {
  try {
    const { id } = req.params;
    const expense = await Expense.findById(id);
    if (!expense) return res.status(404).json({ error: 'Không tìm thấy khoản chi tiêu.' });

    const isAdmin = req.user.role === 'admin';
    const isLeader = isLeaderRole(req.user);
    const isOwner = String(expense.user_id) === String(req.user._id);

    if (!isAdmin && expense.approval_status !== 'pending') {
      return res.status(400).json({ error: 'Không thể đổi trạng thái VAT của khoản chi đã được duyệt.' });
    }
    if (!isOwner && !isAdmin) {
      const canManage = isLeader && await canManageUserId(req.user, expense.user_id);
      if (!canManage) {
        return res.status(403).json({ error: 'Bạn không có quyền cập nhật hóa đơn VAT của khoản chi này.' });
      }
    }

    expense.has_vat_invoice = !expense.has_vat_invoice;
    await expense.save();

    res.json({ message: 'Đã cập nhật trạng thái hóa đơn VAT!', has_vat_invoice: expense.has_vat_invoice });
  } catch (error) {
    res.status(500).json({ error: 'Lỗi cập nhật VAT.' });
  }
};

// PUT /api/expenses/:id/staff-paid — Xác nhận trung gian đã trả cho người chi hay chưa
const toggleStaffPaid = async (req, res) => {
  try {
    const { id } = req.params;
    const { paid_to_staff } = req.body;

    const expense = await Expense.findById(id).populate('user_id', 'full_name');
    if (!expense) return res.status(404).json({ error: 'Không tìm thấy khoản chi tiêu.' });

    const isAdmin = req.user.role === 'admin';
    const isLeader = isLeaderRole(req.user);
    const isOwner = String(expense.user_id?._id || expense.user_id) === String(req.user._id);
    const isAdvancer = expense.advanced_by && String(expense.advanced_by) === String(req.user._id);

    // SE-8: leader chỉ được cập nhật khoản của nhân sự thuộc phạm vi quản lý (như toggleVat); owner/advancer giữ nguyên
    let canManage = false;
    if (!isAdmin && !isOwner && !isAdvancer && isLeader) {
      canManage = await canManageUserId(req.user, expense.user_id?._id || expense.user_id);
    }
    if (!isAdmin && !isOwner && !isAdvancer && !canManage) {
      return res.status(403).json({ error: 'Bạn không có quyền cập nhật trạng thái chi trả cho người chi.' });
    }

    const nextPaidToStaff = paid_to_staff !== undefined ? Boolean(paid_to_staff) : !expense.paid_to_staff;
    expense.paid_to_staff = nextPaidToStaff;
    expense.paid_to_staff_at = nextPaidToStaff ? new Date() : null;
    await expense.save();

    res.json({
      message: nextPaidToStaff ? 'Đã đánh dấu đã trả tiền cho người chi! ✅' : 'Đã hoàn tác về chưa trả người chi! 🔄',
      paid_to_staff: expense.paid_to_staff,
      paid_to_staff_at: expense.paid_to_staff_at,
    });
  } catch (error) {
    console.error('ToggleStaffPaid error:', error);
    res.status(500).json({ error: 'Lỗi cập nhật trạng thái chi trả cho người chi.' });
  }
};

// PUT /api/expenses/:id/advanced-by — Chỉ định hoặc chuyển người ứng tiền thay
const updateAdvancedBy = async (req, res) => {
  try {
    const { id } = req.params;
    const { advanced_by } = req.body; // user_id or null

    const expense = await Expense.findById(id);
    if (!expense) return res.status(404).json({ error: 'Không tìm thấy khoản chi tiêu.' });

    const isAdmin = req.user.role === 'admin';
    const isLeader = isLeaderRole(req.user);
    const isOwner = String(expense.user_id) === String(req.user._id);

    // SE-8: leader ngoài phạm vi quản lý không được chuyển người ứng khoản của nhân sự phòng khác
    let canManage = false;
    if (!isAdmin && !isOwner && isLeader) {
      canManage = await canManageUserId(req.user, expense.user_id);
    }
    if (!isAdmin && !isOwner && !canManage) {
      return res.status(403).json({ error: 'Bạn không có quyền chuyển người ứng cho khoản chi này.' });
    }

    expense.advanced_by = advanced_by || null;
    await expense.save();

    const populated = await Expense.findById(id)
      .populate('user_id', '_id full_name employee_code department_name avatar_url bank_name bank_account branch')
      .populate('advanced_by', '_id full_name employee_code avatar_url bank_name bank_account branch');

    res.json({
      message: advanced_by ? 'Đã chuyển người ứng tiền thành công! 🔄' : 'Đã chuyển về người chi ban đầu! 🔄',
      expense: populated,
    });
  } catch (error) {
    console.error('UpdateAdvancedBy error:', error);
    res.status(500).json({ error: 'Lỗi cập nhật người ứng tiền.' });
  }
};

module.exports = {
  getExpenses,
  createExpense,
  updateExpense,
  deleteExpense,
  approveExpense,
  markAsPaid,
  toggleVat,
  toggleStaffPaid,
  updateAdvancedBy,
};
