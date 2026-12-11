// controllers/projectController.js - CRUD Quản Lý Dự Án / Công Trình (ET Architects)
const Project = require('../models/Project');
const { escapeRegex, asString } = require('../utils/inputGuards');

// GET /api/projects
const getProjects = async (req, res) => {
  try {
    const { active_only, search, category, status, sort, my_only, compact } = req.query;
    // BE2-2: field vào filter phải là string; object ({$gt:''}) -> 400 thay vì match-all/500
    for (const [fieldName, fieldValue] of [['search', search], ['category', category], ['status', status]]) {
      if (fieldValue !== undefined && asString(fieldValue) === null) {
        return res.status(400).json({ error: `Tham số ${fieldName} không hợp lệ.` });
      }
    }
    let filter = { is_active: { $ne: false } };

    if (active_only === 'true') {
      filter.status = { $in: ['active', 'Đang tiến hành', 'Cần thực hiện'] };
    }
    if (category && category !== 'all') {
      filter.category = category;
    }
    if (status && status !== 'all') {
      filter.status = status;
    }
    if (search && search.trim()) {
      const q = escapeRegex(search.trim());
      filter.$or = [
        { name: { $regex: q, $options: 'i' } },
        { code: { $regex: q, $options: 'i' } },
        { client_name: { $regex: q, $options: 'i' } },
        { pm_name: { $regex: q, $options: 'i' } },
      ];
    }

    // Chỉ Admin mới xem được toàn bộ dự án công ty; Tất cả Nhân sự (Leader, Employee, Staff...) chỉ xem dự án mình tham gia hoặc phụ trách
    const isAdmin = req.user && req.user.role === 'admin';
    if (!isAdmin || my_only === 'true') {
      const userConditions = [
        { members: req.user._id },
        { pm_id: req.user._id },
      ];
      // SE-8: bỏ fallback khớp pm_name theo tên — hai nhân sự trùng tên sẽ lẫn quyền PM của nhau.
      // Dữ liệu cũ thiếu pm_id không tự map theo tên nữa: PM phải được gán pm_id thủ công trong dữ liệu.

      if (filter.$or) {
        const searchOr = filter.$or;
        delete filter.$or;
        filter.$and = [
          { $or: searchOr },
          { $or: userConditions }
        ];
      } else {
        filter.$or = userConditions;
      }
    }

    let sortOption = { created_at: -1 };
    if (sort === 'name_asc') sortOption = { name: 1 };
    else if (sort === 'name_desc') sortOption = { name: -1 };
    else if (sort === 'date_asc') sortOption = { created_at: 1 };
    else if (sort === 'date_desc') sortOption = { created_at: -1 };
    else if (sort === 'progress_desc') sortOption = { progress: -1 };

    const compactMode = compact === 'true';
    const memberFields = compactMode
      ? 'full_name employee_code'
      : 'full_name email avatar_url employee_code position phone';
    const compactProjectFields = 'name code category sub_project avatar_url address client_name pm_id pm_name status members deadline start_date progress is_active created_at updated_at';
    const findProjects = () => {
      let query = Project.find(filter);
      if (compactMode) query = query.select(compactProjectFields);
      return query
        .populate('members', memberFields)
        .populate('pm_id', memberFields)
        .sort(sortOption);
    };

    const projects = await findProjects();

    res.json(projects);
  } catch (error) {
    console.error('GetProjects error:', error);
    res.status(500).json({ error: 'Lỗi lấy danh sách dự án.' });
  }
};

// POST /api/projects - Tạo dự án
const createProject = async (req, res) => {
  const { name, code, category, sub_project, avatar_url, address, client_name, pm_id, pm_name, note, status, members, deadline, start_date, progress } = req.body;

  // BE2-2/F2: name phải là string; object -> 400 trước khi .trim() (ngoài try)
  if (typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Tên dự án là bắt buộc.' });
  }
  // BE2-2 residual: field phụ dạng chuỗi cũng ép string -> 400 thay vì 500 khi .trim()
  for (const [fieldName, fieldValue] of Object.entries({ code, sub_project, address, client_name, pm_name, note })) {
    if (fieldValue != null && typeof fieldValue !== 'string') {
      return res.status(400).json({ error: `Trường ${fieldName} không hợp lệ.` });
    }
  }

  try {
    const project = await Project.create({
      name: name.trim(),
      code: code ? code.trim() : `DA-${Date.now().toString().slice(-4)}`,
      category: category || 'Kiến trúc',
      sub_project: sub_project ? sub_project.trim() : null,
      avatar_url: avatar_url || null,
      address: address ? address.trim() : null,
      client_name: client_name ? client_name.trim() : null,
      pm_id: pm_id || null,
      pm_name: pm_name ? pm_name.trim() : null,
      note: note ? note.trim() : null,
      status: status || 'Đang tiến hành',
      members: Array.isArray(members) ? members : [],
      deadline: deadline || null,
      start_date: start_date || null,
      progress: typeof progress === 'number' ? progress : 0,
    });

    const populatedProject = await Project.findById(project._id)
      .populate('members', 'full_name email avatar_url employee_code position phone')
      .populate('pm_id', 'full_name email avatar_url employee_code position phone');
    res.status(201).json({ message: 'Tạo dự án thành công ✅', project: populatedProject });
  } catch (error) {
    console.error('CreateProject error:', error);
    res.status(500).json({ error: 'Lỗi tạo dự án.' });
  }
};

// PUT /api/projects/:id - Cập nhật thông tin dự án
const updateProject = async (req, res) => {
  const { id } = req.params;
  const { name, code, category, sub_project, avatar_url, address, client_name, pm_id, pm_name, note, status, members, deadline, start_date, progress } = req.body;

  try {
    const project = await Project.findById(id);
    if (!project) {
      return res.status(404).json({ error: 'Không tìm thấy dự án.' });
    }

    // Phân quyền: Chỉ Admin hoặc PM (khớp pm_id) mới có quyền sửa — không còn khớp theo pm_name
    const isAdmin = req.user.role === 'admin';
    const isPM = Boolean(project.pm_id && project.pm_id.toString() === req.user._id.toString());

    if (!isAdmin && !isPM) {
      return res.status(403).json({ error: 'Chỉ Admin hoặc PM phụ trách dự án này mới có quyền chỉnh sửa thông tin dự án.' });
    }

    if (name !== undefined) project.name = name.trim();
    if (code !== undefined) project.code = code.trim();
    if (category !== undefined) project.category = category;
    if (sub_project !== undefined) project.sub_project = sub_project ? sub_project.trim() : null;
    if (avatar_url !== undefined) project.avatar_url = avatar_url || null;
    if (address !== undefined) project.address = address ? address.trim() : null;
    if (client_name !== undefined) project.client_name = client_name ? client_name.trim() : null;
    if (pm_id !== undefined) project.pm_id = pm_id || null;
    if (pm_name !== undefined) project.pm_name = pm_name ? pm_name.trim() : null;
    if (note !== undefined) project.note = note ? note.trim() : null;
    if (status !== undefined) project.status = status;
    if (members !== undefined && Array.isArray(members)) project.members = members;
    if (deadline !== undefined) project.deadline = deadline;
    if (start_date !== undefined) project.start_date = start_date;
    if (progress !== undefined) project.progress = Number(progress) || 0;

    await project.save();
    const populatedProject = await Project.findById(project._id)
      .populate('members', 'full_name email avatar_url employee_code position phone')
      .populate('pm_id', 'full_name email avatar_url employee_code position phone');
    res.json({ message: 'Đã cập nhật dự án thành công ✅', project: populatedProject });
  } catch (error) {
    console.error('UpdateProject error:', error);
    res.status(500).json({ error: 'Lỗi cập nhật dự án.' });
  }
};

// DELETE /api/projects/:id - Xóa dự án
const deleteProject = async (req, res) => {
  try {
    await Project.findByIdAndUpdate(req.params.id, { is_active: false });
    res.json({ message: 'Đã xóa dự án.' });
  } catch (error) {
    res.status(500).json({ error: 'Lỗi xóa dự án.' });
  }
};

module.exports = { getProjects, createProject, updateProject, deleteProject };
