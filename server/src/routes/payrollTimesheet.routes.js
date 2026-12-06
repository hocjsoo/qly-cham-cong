// routes/payrollTimesheet.routes.js — Bảng chốt công tháng T1–T5 (Admin only)
const express = require('express');
const authMiddleware = require('../middlewares/authMiddleware');
const { requireRole } = require('../middlewares/roleMiddleware');
const {
  getPayrollTimesheet,
  upsertEntry,
  deleteEntry,
  confirmSuggestions,
  exportPayrollTimesheet,
} = require('../controllers/payrollTimesheetController');

const router = express.Router();

// Toàn bộ API chốt công T1–T5 chỉ dành cho Admin
router.use(authMiddleware, requireRole('admin'));

router.get('/', getPayrollTimesheet);
router.get('/export', exportPayrollTimesheet);
router.put('/entry', upsertEntry);
router.delete('/entry/:userId/:date', deleteEntry);
router.post('/confirm-suggestions', confirmSuggestions);

module.exports = router;