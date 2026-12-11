// routes/correction.routes.js
const express = require('express');
const router = express.Router();
const { createCorrection, getCorrections, approveCorrection, rejectCorrection } = require('../controllers/correctionController');
const authMiddleware = require('../middlewares/authMiddleware');
const { requireRole } = require('../middlewares/roleMiddleware');

router.use(authMiddleware);

// GET /api/corrections - Lấy danh sách
router.get('/', getCorrections);

// POST /api/corrections - Gửi yêu cầu đính chính
router.post('/', createCorrection);

// PUT /api/corrections/:id/approve - Duyệt (SE-8: admin only; leader-check trong controller giữ làm defense-in-depth)
router.put('/:id/approve', requireRole('admin'), approveCorrection);

// PUT /api/corrections/:id/reject - Từ chối (SE-8: admin only)
router.put('/:id/reject', requireRole('admin'), rejectCorrection);

module.exports = router;
