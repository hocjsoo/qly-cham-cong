import ImageLightbox from "../components/ImageLightbox";
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Plus, Edit2, X, Check, FileText, Clock, CheckCircle2, XCircle,
  Sparkles, Search, Camera, AlertTriangle, Bike, RotateCcw,
  Trash2, Info
} from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../services/api';
import useAuthStore from '../stores/authStore';
import useSettingsStore from '../stores/settingsStore';
import HeaderActions from '../components/HeaderActions';
import FlaggedVerificationTab from '../components/requests/FlaggedVerificationTab';
import { compressImageFile } from '../utils/compressImage';
import { clearPendingCountCache } from '../services/pendingCountCache';

function ConfirmDialog({ title, message, confirmLabel = 'Xác nhận', danger = true, onConfirm, onCancel }) {
  return (
    <div className="modal-overlay" style={{ zIndex: 600 }} onClick={onCancel}>
      <div className="modal-sheet animate-slide-up" onClick={e => e.stopPropagation()} style={{ maxWidth: '420px', margin: '0 auto' }}>
        <div className="modal-sheet__handle" />
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
          <div style={{
            width: '36px', height: '36px', borderRadius: '10px',
            background: danger ? 'var(--red-soft)' : 'var(--yellow-soft)',
            display: 'flex', alignItems: 'center', justifyContent: 'center'
          }}>
            <AlertTriangle size={20} color={danger ? 'var(--red)' : 'var(--yellow)'} />
          </div>
          <div style={{ fontSize: '16px', fontWeight: 800, color: 'var(--text)' }}>{title}</div>
        </div>
        <div style={{ fontSize: '13px', color: 'var(--text-secondary)', lineHeight: 1.6, marginBottom: '20px' }}>
          {message}
        </div>
        <div style={{ display: 'flex', gap: '10px' }}>
          <button onClick={onCancel} className="btn btn--ghost btn--full" style={{ padding: '10px', fontWeight: 700 }}>
            Hủy bỏ
          </button>
          <button
            onClick={onConfirm}
            className="btn btn--full"
            style={{
              background: danger ? 'var(--red)' : 'var(--primary)',
              color: '#fff',
              border: 'none',
              fontWeight: 800,
              padding: '10px'
            }}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

// Nhóm đơn từ theo Quy chế ET-HR-2027 (3 nhóm của khách + nhóm phụ "Khác")
const REQUEST_GROUPS = [
  { key: 'leave', label: 'Nghỉ phép & Chế độ' },
  { key: 'work', label: 'Công tác, WFH & Thay đổi lịch' },
  { key: 'attendance', label: 'Giải trình & Chấm công' },
  { key: 'other', label: 'Khác' },
];

// rev 2 = đồng bộ Quy chế ET-HR-2027 (06/12/2026). Bản ghi đè trong settings chỉ
// được merge khi rev khớp DEFAULT (phòng store cũ trên production).
const DEFAULT_REQUEST_GUIDELINES = {
  annual_leave: {
    label: "🏖️ Nghỉ phép năm (P)",
    desc: "01 ngày/tháng (trong quỹ phép luật định); nghỉ có hưởng nguyên lương",
    timing: "Đăng ký trước ít nhất 02 ngày / Lý do phù hợp",
    requirement: "Báo QL hoặc nộp đơn trên ET Office Portal; bàn giao công việc liên quan",
    impact: "Trừ quỹ phép năm & tính đủ 1.0 công hưởng lương",
    color: "var(--green)",
    bg: "var(--green-soft)",
    rev: 2,
  },
  sick_leave: {
    label: "🏥 Nghỉ ốm (O)",
    desc: "Sử dụng khi ốm, sức khỏe không đảm bảo làm việc",
    timing: "Báo Quản lý sớm nhất có thể; nộp đơn/bổ sung khi có thể",
    requirement: "Bổ sung hồ sơ y tế nếu có để hưởng chế độ (BHXH)",
    impact: "Hưởng lương theo chính sách hỗ trợ ET khi QL xác nhận (1.0 công/ngày)",
    color: "var(--yellow)",
    bg: "var(--yellow-soft)",
    rev: 2,
  },
  unpaid_leave: {
    label: "⚪ Nghỉ không lương (KL)",
    desc: "Nghỉ việc cá nhân không hưởng lương, không thuộc phép",
    timing: "Đăng ký trước ít nhất 02 ngày / Lý do phù hợp",
    requirement: "Bàn giao công việc cho người trực thay",
    impact: "Tính 0.0 công, không trừ quỹ phép",
    color: "var(--text-muted)",
    bg: "var(--bg-raised)",
    rev: 2,
  },
  special_leave: {
    label: "💌 Nghỉ Hỷ/Tang/Việc riêng (VR)",
    desc: "Bản thân kết hôn 03 ngày; con kết hôn 01 ngày; tang lễ 03 ngày (cha/mẹ, vợ/chồng, con)",
    timing: "Báo Quản lý sớm nhất có thể; nộp đơn trước khi nghỉ (tang: báo ngay)",
    requirement: "Chọn đúng lý do và bổ sung giấy tờ liên quan nếu có",
    impact: "Hưởng lương đủ công trong định mức, không trừ quỹ phép năm",
    color: "var(--primary)",
    bg: "var(--primary-soft)",
    rev: 2,
  },
  maternity_leave: {
    label: "🤰 Thai sản/Khám thai/Dưỡng sức (TS)",
    desc: "Thai sản, chăm con, khám thai, dưỡng sức theo chế độ BHXH",
    timing: "Đăng ký trước theo lịch (khám thai, sinh); bổ sung hồ sơ sau",
    requirement: "Bổ sung hồ sơ liên quan (giấy khám, giấy sinh con…) cho kế toán",
    impact: "Theo chế độ BHXH; không trừ quỹ phép năm",
    color: "#8b5cf6",
    bg: "rgba(139, 92, 246, 0.12)",
    rev: 2,
  },
  business_trip: {
    label: "💼 CT trong nước (CT1)",
    desc: "Công tác trong nước, ngoài nội thành Hà Nội",
    timing: "Trước ít nhất 01 ngày làm việc",
    requirement: "Ghi rõ dự án và bàn giao công việc tại văn phòng",
    impact: "Phụ cấp tối thiểu 200.000đ/ngày; tính đủ 1.0 công/ngày",
    color: "var(--primary)",
    bg: "var(--primary-soft)",
    rev: 2,
  },
  foreign_trip: {
    label: "✈️ CT nước ngoài (CT2)",
    desc: "Công tác nước ngoài theo yêu cầu dự án",
    timing: "Trước ít nhất 01 ngày làm việc",
    requirement: "Báo cáo lịch trình chi tiết và liên lạc với PM",
    impact: "Phụ cấp tối thiểu 500.000đ/ngày; không tính trùng CT1 cùng ngày",
    color: "#8b5cf6",
    bg: "rgba(139, 92, 246, 0.12)",
    rev: 2,
  },
  wfh: {
    label: "🏠 Work from home (WFH)",
    desc: "Làm việc tại nhà theo kế hoạch hoặc lý do đặc biệt",
    timing: "Đăng ký trước ngày làm việc phát sinh",
    requirement: "Báo cáo công việc và tiến độ hàng ngày cho Quản lý",
    impact: "Mặc định 0.5 công/ngày; bất khả kháng được duyệt = 1.0 công; không tính OT/ca đêm",
    color: "var(--blue)",
    bg: "var(--blue-soft)",
    rev: 2,
  },
  compensatory_leave: {
    label: "🔁 Đổi ca/Nghỉ bù (NB)",
    desc: "Áp dụng khi đã làm ca đêm (22h–06h), ngày nghỉ/Lễ và cần đổi giờ hoặc nghỉ bù",
    timing: "Cần Quản lý duyệt trước (trước ngày đổi ca/nghỉ bù)",
    requirement: "Ghi rõ ngày làm ca đêm/lễ đã làm và lịch làm bù",
    impact: "Được duyệt: tính đủ 1.0 công, không trừ phép năm; không tự động đi muộn/nghỉ sáng hôm sau",
    color: "var(--green)",
    bg: "var(--green-soft)",
    rev: 2,
  },
  late: {
    label: "⏰ GT · Đi muộn",
    desc: "Đến sau giờ làm việc quy định (sau 09:00)",
    timing: "Trong 07 ngày kể từ ngày phát sinh hoặc đến hết tháng (tùy hạn nào tới trước)",
    requirement: "Ghi rõ lý do và thời gian đến",
    impact: "Sau khi QL duyệt: ghi nhận đúng giờ làm việc thực tế trong ngày",
    color: "var(--yellow)",
    bg: "var(--yellow-soft)",
    rev: 2,
  },
  early_leave: {
    label: "🏃 GT · Về sớm",
    desc: "Rời công ty trước giờ kết thúc ca (trước 18:30)",
    timing: "Trong 07 ngày kể từ ngày phát sinh hoặc đến hết tháng (tùy hạn nào tới trước)",
    requirement: "Ghi rõ lý do và bàn giao công việc còn dở",
    impact: "Sau khi QL duyệt: ghi nhận về sớm hợp lệ",
    color: "var(--yellow)",
    bg: "var(--yellow-soft)",
    rev: 2,
  },
  forgot_checkout: {
    label: "🚪 GT · Bổ sung giờ ra",
    desc: "Đã check-in nhưng quên check-out lúc ra về",
    timing: "Trong 07 ngày kể từ ngày phát sinh hoặc đến hết tháng (tùy hạn nào tới trước)",
    requirement: "Nhập chính xác giờ ra thực tế đề xuất & lý do",
    impact: "Cập nhật giờ ra, tính lại giờ công; thiếu một lượt chấm công tạm ghi nhận 0,5 ngày công (04 giờ)",
    color: "var(--yellow)",
    bg: "var(--yellow-soft)",
    rev: 2,
  },
  overtime: {
    label: "⏱️ Đăng ký tăng ca (OT)",
    desc: "Làm thêm giờ ngoài giờ chuẩn theo yêu cầu dự án và được duyệt",
    timing: "Đăng ký trước hoặc trong ca làm thêm; QL xác nhận thời gian thực tế",
    requirement: "Ghi rõ dự án, nội dung công việc; khung 19h00–21h00 (02 giờ = 0,25 công)",
    impact: "Ghi nhận giờ OT (T2) sau khi QL xác nhận; sau 21h00 cần GĐ duyệt bổ sung; không tự tính OT khi checkout muộn",
    color: "var(--primary)",
    bg: "var(--primary-soft)",
    rev: 2,
  },
  night_shift: {
    label: "🌙 Đăng ký ca đêm (Đ)",
    desc: "Đăng ký làm việc ban đêm, khung 22h00–06h00 sáng hôm sau",
    timing: "Đăng ký trước khi làm ca; QL phê duyệt/đề xuất",
    requirement: "Ghi rõ dự án, ngày làm ca và giờ dự kiến",
    impact: "Sau khi duyệt: ghi nhận giờ ban đêm (T4) khi QL xác nhận; không mặc định nghỉ hoặc đi muộn sáng hôm sau (cần đơn Đổi ca/Nghỉ bù)",
    color: "#6366f1",
    bg: "rgba(99, 102, 241, 0.12)",
    rev: 2,
  },
  vehicle_update: {
    label: "🛵 Đổi thông tin gửi xe",
    desc: "Thay đổi biển số xe, loại xe đăng ký vé xe tòa nhà",
    timing: "02 Đợt: Ngày 10 hoặc 25 hàng tháng",
    requirement: "Cung cấp chính xác Loại xe, Biển số và Màu xe",
    impact: "Tự động cập nhật biển số & vị trí gửi xe vào hồ sơ cá nhân",
    color: "var(--primary)",
    bg: "var(--primary-soft)",
    rev: 2,
  },
  other: {
    label: "📌 Khác (K)",
    desc: "Các trường hợp phát sinh đặc biệt khác",
    timing: "Nộp trước hoặc ngay khi phát sinh",
    requirement: "Ghi rõ chi tiết lý do và đề xuất",
    impact: "Lưu nhật ký giải trình & gửi thông báo đến quản lý",
    color: "var(--text-secondary)",
    bg: "var(--bg-raised)",
    rev: 2,
  },
};

const TYPE_CONFIG = {
  annual_leave:        { label: '🏖️ Nghỉ phép năm (P)',              group: 'leave', rev: 2, color: 'var(--green)', bg: 'var(--green-soft)' },
  sick_leave:          { label: '🏥 Nghỉ ốm (O)',                     group: 'leave', rev: 2, color: 'var(--yellow)', bg: 'var(--yellow-soft)' },
  unpaid_leave:        { label: '⚪ Nghỉ không lương (KL)',           group: 'leave', rev: 2, color: 'var(--text-muted)', bg: 'var(--bg-raised)' },
  special_leave:       { label: '💌 Nghỉ Hỷ/Tang/Việc riêng (VR)',    group: 'leave', rev: 2, color: 'var(--primary)', bg: 'var(--primary-soft)' },
  maternity_leave:     { label: '🤰 Thai sản/Khám thai/Dưỡng sức (TS)', group: 'leave', rev: 2, color: '#8b5cf6', bg: 'rgba(139, 92, 246, 0.12)' },
  business_trip:       { label: '💼 CT trong nước (CT1)',            group: 'work', rev: 2, color: 'var(--primary)', bg: 'var(--primary-soft)' },
  foreign_trip:        { label: '✈️ CT nước ngoài (CT2)',           group: 'work', rev: 2, color: '#8b5cf6', bg: 'rgba(139, 92, 246, 0.12)' },
  wfh:                 { label: '🏠 Work from home (WFH)',           group: 'work', rev: 2, color: 'var(--blue)', bg: 'var(--blue-soft)' },
  compensatory_leave:  { label: '🔁 Đổi ca/Nghỉ bù (NB)',            group: 'work', rev: 2, color: 'var(--green)', bg: 'var(--green-soft)' },
  late:                { label: '⏰ GT · Đi muộn',                   group: 'attendance', rev: 2, color: 'var(--yellow)', bg: 'var(--yellow-soft)' },
  early_leave:         { label: '🏃 GT · Về sớm',                    group: 'attendance', rev: 2, color: 'var(--yellow)', bg: 'var(--yellow-soft)' },
  forgot_checkout:     { label: '🚪 GT · Bổ sung giờ ra',            group: 'attendance', rev: 2, color: 'var(--yellow)', bg: 'var(--yellow-soft)' },
  overtime:            { label: '⏱️ Đăng ký tăng ca (OT)',           group: 'attendance', rev: 2, color: 'var(--primary)', bg: 'var(--primary-soft)' },
  night_shift:         { label: '🌙 Đăng ký ca đêm (Đ)',             group: 'attendance', rev: 2, color: '#6366f1', bg: 'rgba(99, 102, 241, 0.12)' },
  vehicle_update:      { label: '🛵 Đổi thông tin gửi xe',           group: 'other', rev: 2, color: 'var(--primary)', bg: 'var(--primary-soft)' },
  other:               { label: '📌 Khác (K)',                       group: 'other', rev: 2, color: 'var(--text-secondary)', bg: 'var(--bg-raised)' },
};

// Lý do cụ thể (reason_category) — mirror registry server (utils/requestTypes.js)
const REASON_CATEGORIES = {
  special_leave: [
    { key: 'marriage_self', label: 'Bản thân kết hôn — 03 ngày' },
    { key: 'marriage_child', label: 'Con kết hôn — 01 ngày' },
    { key: 'funeral', label: 'Tang lễ — 03 ngày' },
  ],
  maternity_leave: [
    { key: 'maternity', label: 'Thai sản' },
    { key: 'prenatal_check', label: 'Khám thai' },
    { key: 'recuperation', label: 'Dưỡng sức' },
  ],
};

// 3 type giải trình công ở DB, gộp 1 thẻ trên UI
const GT_CASES = [
  { key: 'late', label: 'Đi muộn (sau 09:00)' },
  { key: 'early_leave', label: 'Về sớm (trước 18:30)' },
  { key: 'forgot_checkout', label: 'Bổ sung giờ ra' },
];
const EXPLANATION_TYPES = GT_CASES.map(c => c.key);

const STATUS_CONFIG = {
  pending:   { label: 'Chờ duyệt',  cls: 'badge--warning', icon: <Clock size={12} />, border: 'var(--yellow)' },
  approved:  { label: 'Đã duyệt',   cls: 'badge--success', icon: <CheckCircle2 size={12} />, border: 'var(--green)' },
  rejected:  { label: 'Từ chối',    cls: 'badge--danger',  icon: <XCircle size={12} />, border: 'var(--red)' },
};

const formatDate = (iso) => {
  if (!iso) return '';
  return new Date(iso + 'T00:00:00').toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' });
};

const formatTime = (dateVal) => {
  if (!dateVal) return '—';
  try {
    const d = new Date(dateVal);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });
  } catch {
    return '—';
  }
};

const REJECT_REASONS_SUGGESTIONS = [
  'Ảnh Selfie không rõ mặt / Không hợp lệ',
  'Vị trí ngoài văn phòng không báo trước',
  'Nghi vấn chấm công hộ / Gian lận',
  'Thiết bị lạ chưa đăng ký phê duyệt',
  'Không có mặt tại nơi làm việc',
];

export default function RequestsPage() {
  const [searchParams] = useSearchParams();
  const initialTab = searchParams.get('tab') || 'mine';

  const user = useAuthStore(state => state.user);
  const systemSettings = useSettingsStore(state => state.settings);
  const updateSettingsState = useSettingsStore(state => state.updateSettingsState);
  const isAdmin = user?.role === 'admin';
  const isManager = user?.role === 'admin' || user?.role === 'manager' || user?.role === 'leader';

  // 3 Primary Tabs: 'mine' | 'pending' | 'history' (plus 'flagged' for managers, 'company' cho mọi người)
  const [tab, setTab] = useState(
    isManager && initialTab === 'flagged' ? 'flagged' :
    isManager && initialTab === 'pending' ? 'pending' :
    initialTab === 'history' ? 'history' : 'mine'
  );

  const [mineList, setMineList] = useState([]);
  const [pendingList, setPendingList] = useState([]);
  // Duyệt hàng loạt ở tab Cần duyệt: chỉ các đơn pending đã tích, duyệt tuần tự từng đơn.
  const [selectedRequestIds, setSelectedRequestIds] = useState([]);
  const [bulkApproving, setBulkApproving] = useState(false);
  const [bulkProgress, setBulkProgress] = useState(0);
  const toggleRequestSelection = (id, checked) => {
    setSelectedRequestIds(prev => checked
      ? (prev.includes(id) ? prev : [...prev, id])
      : prev.filter(x => x !== id));
  };
  // Bảng đơn công khai (mọi nhân sự đều xem được đơn ĐÃ DUYỆT của nhau)
  const [companyList, setCompanyList] = useState([]);
  const companyControllerRef = useRef(null);
  const [projects, setProjects] = useState([]);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const projectsLoadedAtRef = useRef(0);
  const requestControllerRef = useRef(null);
  const flaggedControllerRef = useRef(null);
  const otControllerRef = useRef(null);
  const [loading, setLoading] = useState(false);
  const [requestPage, setRequestPage] = useState(1);
  const [requestPagination, setRequestPagination] = useState({ page: 1, total: 0, totalPages: 1 });

  // Modals
  const [showForm, setShowForm] = useState(false);
  const [showGuidelineModal, setShowGuidelineModal] = useState(false);
  const [showEditGuidelinesModal, setShowEditGuidelinesModal] = useState(false);
  const [guidelines, setGuidelines] = useState(DEFAULT_REQUEST_GUIDELINES);
  const [editingTypeKey, setEditingTypeKey] = useState("annual_leave");
  const [draftGuidelines, setDraftGuidelines] = useState(DEFAULT_REQUEST_GUIDELINES);
  const [savingGuidelines, setSavingGuidelines] = useState(false);

  // Confirm dialog
  const [confirm, setConfirm] = useState(null);

  // Flagged Attendance State
  const [flaggedList, setFlaggedList] = useState([]);
  const [flaggedCounts, setFlaggedCounts] = useState({ pending: 0, approved: 0, rejected: 0, with_photo: 0, with_device: 0, total: 0 });
  const [flaggedTab, setFlaggedTab] = useState('pending');
  const [flaggedLoading, setFlaggedLoading] = useState(false);
  const [flaggedSearch, setFlaggedSearch] = useState('');
  const [verifyingId, setVerifyingId] = useState(null);
  const [rejectFlaggedTarget, setRejectFlaggedTarget] = useState(null);
  const [rejectFlaggedReason, setRejectFlaggedReason] = useState('');
  const [allowRecheckin, setAllowRecheckin] = useState(false);

  // Single Toolbar Filters
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'pending' | 'approved' | 'rejected'
  const [typeFilter, setTypeFilter] = useState('all');
  const [monthFilter, setMonthFilter] = useState(''); // 'YYYY-MM'
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  // Reject Request Modal State
  const [rejectTarget, setRejectTarget] = useState(null);
  const [rejectNote, setRejectNote] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [fullAvatarImage, setFullAvatarImage] = useState(null);
  const [attachmentLoadingId, setAttachmentLoadingId] = useState(null);
  const attachmentCacheRef = useRef(new Map());

  // Create Request Form State
  const [type, setType] = useState('annual_leave');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [reason, setReason] = useState('');
  const [reasonCategory, setReasonCategory] = useState('');
  const [attachmentUrl, setAttachmentUrl] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // Cảnh báo vàng không chặn (server trả warnings khi vượt định mức VR)
  const [submitWarnings, setSubmitWarnings] = useState([]);

  // Dedicated Vehicle Update Fields [P1 Bug Fix]
  const [vehiclePlate, setVehiclePlate] = useState('');
  const [vehicleModel, setVehicleModel] = useState('');
  const [vehicleColor, setVehicleColor] = useState('');
  const [vehicleParkingLocation, setVehicleParkingLocation] = useState('Tòa 17T10 Nguyễn Thị Định');

  // Overnight OT Approval State (Admin only)
  const [pendingOtList, setPendingOtList] = useState([]);
  const [loadingPendingOt, setLoadingPendingOt] = useState(false);
  const [otReviewModal, setOtReviewModal] = useState(null); // { item, mode: 'adjust' | 'reject' }
  const [otHoursInput, setOtHoursInput] = useState('');
  const [otAdjustmentReason, setOtAdjustmentReason] = useState('');
  const [otReviewerNote, setOtReviewerNote] = useState('');
  const [submittingOt, setSubmittingOt] = useState(false);
  const [isOvernightCheckout, setIsOvernightCheckout] = useState(false);

  const getNextDayString = (dateStr) => {
    if (!dateStr) return '';
    const d = new Date(dateStr + 'T00:00:00+07:00');
    d.setDate(d.getDate() + 1);
    return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });
  };

  // --- Cảnh báo thời hạn (mirror server buildRequestDeadlineFlags) ---
  const getVnTodayStr = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });
  const addDaysStr = (dateStr, days) => {
    const d = new Date(dateStr + 'T00:00:00+07:00');
    d.setDate(d.getDate() + days);
    return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });
  };

  // Số ngày làm việc T2–T7 trong khoảng (chỉ xét T2–T7, bỏ CN) — xét định mức VR/TS
  const countWorkingDays = (startStr, endStr) => {
    if (!startStr) return 0;
    const end = endStr || startStr;
    const startDate = new Date(startStr + 'T00:00:00+07:00');
    const endDate = new Date(end + 'T00:00:00+07:00');
    if (isNaN(startDate.getTime()) || isNaN(endDate.getTime()) || endDate < startDate) return 1;
    let count = 0;
    const cur = new Date(startDate);
    while (cur <= endDate) {
      if (cur.getDay() !== 0) count += 1;
      cur.setDate(cur.getDate() + 1);
    }
    return count;
  };

  // Cảnh báo inline khi tạo đơn (không chặn)
  const inlineWarnings = useMemo(() => {
    const list = [];
    if (!startDate) return list;
    const today = getVnTodayStr();
    const currentMonth = today.slice(0, 7);
    if (EXPLANATION_TYPES.includes(type)) {
      if (startDate < addDaysStr(today, -7) || startDate.slice(0, 7) !== currentMonth) {
        list.push('⚠️ Quá hạn giải trình 07 ngày (hoặc khác tháng hiện tại) — QL vẫn có thể duyệt.');
      }
    }
    if (type === 'annual_leave' || type === 'unpaid_leave') {
      if (startDate < addDaysStr(today, 2)) {
        list.push('⚠️ Báo muộn (dưới 02 ngày) — cần QL xác nhận ngoại lệ.');
      }
    }
    if (REASON_CATEGORIES[type]) {
      const meta = REASON_CATEGORIES[type].find(r => r.key === reasonCategory);
      const entitlement = type === 'special_leave'
        ? ({ marriage_self: 3, marriage_child: 1, funeral: 3 })[reasonCategory]
        : undefined;
      const requested = countWorkingDays(startDate, endDate);
      if (entitlement && requested > entitlement) {
        list.push(`⚠️ Vượt định mức ${entitlement} ngày (${meta?.label || reasonCategory}) — cần QL/GĐ xác nhận.`);
      }
    }
    return list;
  }, [startDate, endDate, type, reasonCategory]);

  // Load Guidelines from settings (chỉ merge entry có rev khớp DEFAULT — phòng store cũ)
  useEffect(() => {
    if (systemSettings?.request_guidelines && typeof systemSettings.request_guidelines === 'object') {
      const stored = systemSettings.request_guidelines;
      const merged = { ...DEFAULT_REQUEST_GUIDELINES };
      Object.keys(DEFAULT_REQUEST_GUIDELINES).forEach(key => {
        const entry = stored[key];
        const def = DEFAULT_REQUEST_GUIDELINES[key];
        if (entry && typeof entry === 'object' && Number(entry.rev) === def.rev) {
          merged[key] = { ...def, ...entry, rev: def.rev };
        }
      });
      setGuidelines(merged);
      setDraftGuidelines(merged);
    }
  }, [systemSettings]);

  const handleSaveGuidelines = async () => {
    setSavingGuidelines(true);
    try {
      const { data } = await api.put("/settings", { request_guidelines: draftGuidelines });
      updateSettingsState(data?.settings || data || { ...systemSettings, request_guidelines: draftGuidelines });
      setGuidelines(draftGuidelines);
      toast.success("Đã cập nhật quy định đơn từ thành công! 💾");
      setShowEditGuidelinesModal(false);
    } catch (err) {
      toast.error(err?.response?.data?.error || "Lỗi lưu quy định đơn từ");
    } finally {
      setSavingGuidelines(false);
    }
  };

  // Load Data
  const loadData = useCallback(async () => {
    if (!['mine', 'pending', 'history'].includes(tab)) return;
    requestControllerRef.current?.abort();
    const controller = new AbortController();
    requestControllerRef.current = controller;
    try {
      setLoading(true);
      const params = new URLSearchParams({ page: String(requestPage), limit: '20' });
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (typeFilter !== 'all') params.set('type', typeFilter);
      if (monthFilter) params.set('month', monthFilter);
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());
      if (tab === 'mine') {
        const { data } = await api.get(`/requests/my-requests?${params}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setMineList(Array.isArray(data) ? data : (data?.requests || []));
        setRequestPagination(data?.pagination || { page: 1, total: Array.isArray(data) ? data.length : 0, totalPages: 1 });
      } else if (tab === 'pending' || tab === 'history') {
        params.set('status', tab === 'pending' ? 'pending' : 'history');
        const { data } = await api.get(`/requests/pending?${params}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setPendingList(Array.isArray(data) ? data : (data?.requests || []));
        setRequestPagination(data?.pagination || { page: 1, total: Array.isArray(data) ? data.length : 0, totalPages: 1 });
      }
    } catch (err) {
      if (!controller.signal.aborted) toast.error(err?.response?.data?.error || 'Lỗi tải danh sách đơn');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [debouncedSearch, monthFilter, requestPage, statusFilter, tab, typeFilter]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    setRequestPage(1);
  }, [tab, statusFilter, typeFilter, monthFilter, debouncedSearch]);

  // Đổi tab/bộ lọc/trang thì bỏ chọn cũ — tránh duyệt nhầm đơn không còn hiển thị.
  useEffect(() => {
    setSelectedRequestIds([]);
  }, [tab, statusFilter, typeFilter, monthFilter, debouncedSearch, requestPage]);

  const selfieCacheRef = useRef(new Map());
  const selfieRequestRef = useRef(new Map());
  const failedSelfieRef = useRef(new Set());
  const [selfieLoadingId, setSelfieLoadingId] = useState(null);

  const fetchSelfiePhoto = useCallback(recordId => {
    const id = String(recordId || '');
    const cached = selfieCacheRef.current.get(id);
    if (cached) return Promise.resolve(cached);

    const inFlight = selfieRequestRef.current.get(id);
    if (inFlight) return inFlight;

    const request = api.get(`/attendance/${id}/selfie`, { timeout: 20000 })
      .then(response => {
        const selfieUrl = response?.data?.selfie_url;
        if (!selfieUrl) throw new Error('missing selfie');
        selfieCacheRef.current.set(id, selfieUrl);
        return selfieUrl;
      })
      .finally(() => selfieRequestRef.current.delete(id));

    selfieRequestRef.current.set(id, request);
    return request;
  }, []);

  const handleOpenSelfiePhoto = useCallback(async (item, displayName, dateStr) => {
    const recordId = item?._id || item?.id;
    if (!recordId) return;
    const strRecordId = String(recordId);
    const previouslyFailed = failedSelfieRef.current.has(strRecordId);
    const cached = selfieCacheRef.current.get(strRecordId);
    if (cached && !previouslyFailed) {
      setFullAvatarImage({ url: cached, title: `Ảnh Selfie: ${displayName} (${dateStr})` });
      return;
    }
    if (item.selfie_url && !previouslyFailed) {
      selfieCacheRef.current.set(strRecordId, item.selfie_url);
      setFullAvatarImage({ url: item.selfie_url, title: `Ảnh Selfie: ${displayName} (${dateStr})` });
      return;
    }

    failedSelfieRef.current.delete(strRecordId);
    // Mở ngay Lightbox ở trạng thái đang tải để người dùng có phản hồi tức thì
    setFullAvatarImage({ url: null, loading: true, title: `Ảnh Selfie: ${displayName} (${dateStr})`, recordId: strRecordId });

    try {
      setSelfieLoadingId(strRecordId);
      const selfieUrl = await fetchSelfiePhoto(strRecordId);
      if (selfieUrl) {
        // Đồng bộ trực tiếp vào danh sách cảnh báo để hiển thị ảnh thumbnail ngay lập tức
        setFlaggedList(prev => prev.map(row => (
          String(row._id || row.id) === strRecordId ? { ...row, selfie_url: selfieUrl } : row
        )));
        setFullAvatarImage(prev => {
          if (!prev || prev.recordId !== strRecordId) return prev;
          return { url: selfieUrl, loading: false, title: `Ảnh Selfie: ${displayName} (${dateStr})` };
        });
      } else {
        setFullAvatarImage(prev => (prev?.recordId === strRecordId ? null : prev));
        toast.error("Không tìm thấy ảnh selfie cho ca làm việc này");
      }
    } catch (err) {
      setFullAvatarImage(prev => (prev?.recordId === strRecordId ? null : prev));
      console.error("Load selfie error:", err);
      const status = err?.response?.status;
      const errorMsg = err?.response?.data?.error;
      const isTimeout = err?.code === 'ECONNABORTED' || err?.message?.includes('timeout');
      if (status === 404) {
        // Tự động chuyển thẻ thành không có ảnh để người dùng không bấm nhầm
        setFlaggedList(prev => prev.map(row => (
          String(row._id || row.id) === strRecordId ? { ...row, has_selfie: false, selfie_url: null } : row
        )));
        toast.error(errorMsg || "Ca làm việc này không có dữ liệu ảnh selfie");
      } else if (status === 403) {
        toast.error(errorMsg || "Bạn không có quyền xem ảnh xác minh của ca làm việc này");
      } else if (isTimeout) {
        toast.error("Tải ảnh quá thời gian quy định. Vui lòng bấm thử lại.");
      } else {
        toast.error(errorMsg || err?.message || "Không tải được ảnh selfie. Vui lòng thử lại");
      }
    } finally {
      setSelfieLoadingId(null);
    }
  }, [fetchSelfiePhoto]);

  const handleOpenRequestAttachment = useCallback(async (request, displayName) => {
    const requestId = request?._id || request?.id;
    if (!requestId) return;
    const strRequestId = String(requestId);
    const cached = attachmentCacheRef.current.get(strRequestId);
    if (cached) {
      setFullAvatarImage({ url: cached, title: `Minh chứng đính kèm: ${displayName}` });
      return;
    }
    if (request.attachment_url) {
      attachmentCacheRef.current.set(strRequestId, request.attachment_url);
      setFullAvatarImage({ url: request.attachment_url, title: `Minh chứng đính kèm: ${displayName}` });
      return;
    }

    setFullAvatarImage({ url: null, loading: true, title: `Minh chứng đính kèm: ${displayName}`, recordId: strRequestId });

    try {
      setAttachmentLoadingId(strRequestId);
      const { data } = await api.get(`/requests/${strRequestId}/attachment`, { timeout: 30000 });
      if (!data?.attachment_url) throw new Error('missing attachment');
      attachmentCacheRef.current.set(strRequestId, data.attachment_url);
      setMineList(prev => prev.map(row => (
        String(row._id || row.id) === strRequestId ? { ...row, attachment_url: data.attachment_url } : row
      )));
      setPendingList(prev => prev.map(row => (
        String(row._id || row.id) === strRequestId ? { ...row, attachment_url: data.attachment_url } : row
      )));
      setFullAvatarImage(prev => {
        if (!prev || prev.recordId !== strRequestId) return prev;
        return { url: data.attachment_url, loading: false, title: `Minh chứng đính kèm: ${displayName}` };
      });
    } catch (err) {
      setFullAvatarImage(prev => (prev?.recordId === strRequestId ? null : prev));
      toast.error(err?.response?.data?.error || err?.message || 'Không tải được ảnh minh chứng');
    } finally {
      setAttachmentLoadingId(null);
    }
  }, []);

  // Tải trước tối đa 6 ảnh đầu tiên khi mạng phù hợp để mở nhanh mà không kéo cả danh sách về máy.
  useEffect(() => {
    if (tab !== 'flagged' || !Array.isArray(flaggedList) || flaggedList.length === 0) return;
    const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (connection?.saveData || /(^|-)2g$/.test(connection?.effectiveType || '')) return;

    let isCancelled = false;
    const pendingItems = flaggedList
      .filter(item => Boolean(item.has_selfie))
      .slice(0, 6)
      .filter(item => {
        const id = String(item._id || item.id || '');
        return !item.selfie_url && !selfieCacheRef.current.has(id) && !failedSelfieRef.current.has(id);
      });

    if (pendingItems.length === 0) return;

    const prefetchSelfies = async () => {
      for (const item of pendingItems) {
        if (isCancelled) break;
        const id = String(item._id || item.id || '');
        try {
          const selfieUrl = await fetchSelfiePhoto(id);
          if (isCancelled) break;
          if (selfieUrl) {
            setFlaggedList(prev => prev.map(row => (
              String(row._id || row.id) === id ? { ...row, selfie_url: selfieUrl } : row
            )));
          }
        } catch {
          // Bỏ qua lỗi prefetch ngầm, không ảnh hưởng trải nghiệm
        }
        await new Promise(r => setTimeout(r, 120));
      }
    };

    const timer = setTimeout(prefetchSelfies, 300);
    return () => {
      isCancelled = true;
      clearTimeout(timer);
    };
  }, [fetchSelfiePhoto, tab, flaggedList]);

  // Flagged Attendance loader
  // Bảng đơn công khai toàn công ty — chỉ đơn ĐÃ DUYỆT, lý do nhạy cảm đã được server ẩn
  const fetchCompanyRequests = useCallback(async () => {
    companyControllerRef.current?.abort();
    const controller = new AbortController();
    companyControllerRef.current = controller;
    try {
      const month = monthFilter || new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).slice(0, 7);
      const params = new URLSearchParams({ month });
      if (typeFilter !== 'all') params.set('type', typeFilter);
      const { data } = await api.get(`/requests/company?${params}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setCompanyList(Array.isArray(data) ? data : (data?.requests || []));
    } catch (err) {
      if (!controller.signal.aborted) toast.error(err?.response?.data?.error || 'Lỗi tải bảng đơn công khai');
    }
  }, [monthFilter, typeFilter]);

  useEffect(() => {
    // Nạp đơn đồng nghiệp đã duyệt để hiện chung trong tab "Đơn của tôi"
    if (tab === 'mine') fetchCompanyRequests();
    return () => companyControllerRef.current?.abort();
  }, [fetchCompanyRequests, tab]);

  const fetchFlagged = useCallback(async (targetStatus) => {
    flaggedControllerRef.current?.abort();
    const controller = new AbortController();
    flaggedControllerRef.current = controller;
    try {
      setFlaggedLoading(true);
      const st = targetStatus || flaggedTab;
      const params = new URLSearchParams(
        st === 'device' || st === 'photo' ? { filter: st } : { status: st }
      );
      params.set('compact', 'true');
      const res = await api.get(`/attendance/flagged?${params}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (res.data) {
        const list = (res.data.flagged || []).map(row => {
          const rowId = String(row._id || row.id || '');
          const cached = selfieCacheRef.current.get(rowId);
          return cached ? { ...row, selfie_url: cached } : row;
        });
        setFlaggedList(list);
        if (res.data.counts) {
          setFlaggedCounts(res.data.counts);
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) toast.error(err?.response?.data?.error || 'Lỗi tải danh sách cảnh báo chấm công');
    } finally {
      if (!controller.signal.aborted) setFlaggedLoading(false);
    }
  }, [flaggedTab]);

  // Overnight OT Approval Loader (Admin Only)
  const fetchPendingOt = useCallback(async () => {
    if (!isAdmin) return;
    otControllerRef.current?.abort();
    const controller = new AbortController();
    otControllerRef.current = controller;
    setLoadingPendingOt(true);
    try {
      const res = await api.get('/attendance/pending-ot', { signal: controller.signal });
      if (controller.signal.aborted) return;
      setPendingOtList(res.data?.pending_ot || []);
    } catch (err) {
      if (!controller.signal.aborted) console.error('Fetch pending OT error:', err);
    } finally {
      if (!controller.signal.aborted) setLoadingPendingOt(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    loadData();
    return () => requestControllerRef.current?.abort();
  }, [loadData]);

  useEffect(() => {
    fetchPendingOt();
    return () => otControllerRef.current?.abort();
  }, [fetchPendingOt]);

  const needsProjects = showForm && ['business_trip', 'foreign_trip', 'overtime'].includes(type);
  useEffect(() => {
    if (!needsProjects || Date.now() - projectsLoadedAtRef.current < 300000) return;
    const controller = new AbortController();
    setProjectsLoading(true);
    api.get('/projects?active_only=true', { signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        setProjects(Array.isArray(data) ? data : []);
        projectsLoadedAtRef.current = Date.now();
      })
      .catch(() => {
        if (!controller.signal.aborted) toast.error('Không tải được danh sách dự án. Vui lòng mở lại đơn để thử lại.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setProjectsLoading(false);
      });
    return () => controller.abort();
  }, [needsProjects]);

  useEffect(() => {
    if (isManager && tab === 'flagged') fetchFlagged();
    return () => flaggedControllerRef.current?.abort();
  }, [fetchFlagged, isManager, tab]);

  useEffect(() => {
    if (tab === 'overnight_ot') fetchPendingOt();
  }, [fetchPendingOt, tab]);

  useEffect(() => {
    const queryType = searchParams.get('type');
    const queryCreate = searchParams.get('create');
    if (queryType && TYPE_CONFIG[queryType]) {
      // type=late|early_leave|forgot_checkout → preselect thẻ GT với đúng case
      setType(queryType);
      setReasonCategory('');
      setSubmitWarnings([]);
      setShowForm(true);
    } else if (queryCreate === 'true') {
      setShowForm(true);
    }
  }, [searchParams]);

  // Mở form mới thì xoá cảnh báo cũ
  useEffect(() => {
    if (!showForm) setSubmitWarnings([]);
  }, [showForm]);

  // Image picker helper
  const handleImagePick = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) {
      toast.error('Kích thước ảnh tối đa là 8MB');
      e.target.value = '';
      return;
    }
    try {
      // Nén xuống ≤1MB như selfie chấm công (FE-10) thay vì gửi nguyên base64 gốc.
      setAttachmentUrl(await compressImageFile(file));
    } catch (err) {
      toast.error(err?.message || 'Không tải được ảnh đính kèm');
    } finally {
      e.target.value = '';
    }
  };

  // Create Request Handler
  const handleCreateRequest = async () => {
    if (!startDate) {
      toast.error('Vui lòng chọn ngày áp dụng');
      return;
    }

    if (REASON_CATEGORIES[type] && !reasonCategory) {
      toast.error(`Vui lòng chọn lý do cụ thể cho đơn "${TYPE_CONFIG[type]?.label || type}"`);
      return;
    }

    if (type === 'night_shift' && (!startTime || !endTime)) {
      toast.error('Đơn ca đêm cần nhập giờ bắt đầu và giờ kết thúc (VD: 22:00 – 06:00)');
      return;
    }

    let finalProposedVehicleInfo = null;
    let finalReason = reason.trim();

    if (type === 'vehicle_update') {
      if (!vehiclePlate.trim() && !vehicleModel.trim()) {
        toast.error('Vui lòng nhập Biển số xe hoặc Loại xe đăng ký mới');
        return;
      }
      const parts = [];
      if (vehicleModel.trim()) parts.push(vehicleModel.trim());
      if (vehicleColor.trim()) parts.push(`Màu ${vehicleColor.trim()}`);
      if (vehiclePlate.trim()) parts.push(`(${vehiclePlate.trim().toUpperCase()})`);
      finalProposedVehicleInfo = parts.join(' - ');

      if (!finalReason) {
        finalReason = `Đổi thông tin phương tiện gửi xe: ${finalProposedVehicleInfo}`;
      }
    }

    if (!finalReason) {
      toast.error('Vui lòng nhập lý do cụ thể');
      return;
    }

    const selectedProj = projects.find(p => p._id === selectedProjectId);

    setSubmitting(true);
    try {
      const { data } = await api.post('/requests', {
        type,
        start_date: startDate,
        end_date: endDate || startDate,
        start_time: startTime || null,
        end_time: endTime || null,
        reason_category: REASON_CATEGORIES[type] ? reasonCategory : null,
        project_id: selectedProjectId || null,
        project_name: selectedProj ? selectedProj.name : null,
        proposed_parking_location: type === 'vehicle_update' ? vehicleParkingLocation : null,
        proposed_vehicle_info: finalProposedVehicleInfo,
        reason: finalReason,
        attachment_url: attachmentUrl || null,
      });

      const warnings = Array.isArray(data?.warnings) ? data.warnings : [];
      setSubmitWarnings(warnings);
      if (warnings.length > 0) {
        // Giữ đơn đã tạo, chỉ hiện cảnh báo vàng không chặn
        toast.warning('Đơn đã được gửi kèm cảnh báo — vui lòng xem lại ⚠️');
      } else {
        toast.success('Gửi đơn thành công! 📝');
        setShowForm(false);
      }
      // Reset form
      setStartDate(''); setEndDate(''); setStartTime(''); setEndTime('');
      setReason(''); setReasonCategory(''); setSelectedProjectId(''); setAttachmentUrl('');
      setVehiclePlate(''); setVehicleModel(''); setVehicleColor('');
      loadData();
    } catch (err) {
      toast.error(err?.response?.data?.error || 'Lỗi gửi đơn');
    } finally {
      setSubmitting(false);
    }
  };

  // Approval actions
  const handleApprove = async (id) => {
    try {
      const res = await api.put(`/requests/${id}/approve`);
      toast.success(res.data?.message || 'Đã duyệt đơn thành công! ✅');
      clearPendingCountCache();
      loadData();
    } catch (err) {
      toast.error(err?.response?.data?.error || 'Lỗi duyệt đơn');
    }
  };

  const handleApproveSelected = () => {
    const ids = [...selectedRequestIds];
    if (!ids.length) return;
    setConfirm({
      title: 'Phê duyệt các đơn đã tích',
      message: `Phê duyệt ${ids.length} đơn đã chọn? Hệ thống sẽ áp dụng hậu quả của từng đơn theo loại đơn hiện có (trừ quỹ phép, ghi nhận giờ công, tính tăng ca...). Đơn thuộc tháng đã khóa hoặc đã được xử lý sẽ bị chặn riêng và vẫn còn trong danh sách.`,
      confirmLabel: `Phê duyệt ${ids.length} đơn`,
      danger: false,
      onConfirm: async () => {
        setConfirm(null);
        setBulkApproving(true);
        let ok = 0;
        const failedIds = [];
        let firstError = '';
        // Tuần tự từng đơn bằng đúng API của luồng duyệt lẻ — không Promise.all vì mỗi đơn
        // có transaction riêng và tháng khóa có thể chặn từng đơn.
        for (let i = 0; i < ids.length; i++) {
          setBulkProgress(i + 1);
          try {
            await api.put(`/requests/${ids[i]}/approve`);
            ok += 1;
          } catch (err) {
            failedIds.push(ids[i]);
            if (!firstError) firstError = err?.response?.data?.error || err?.message || 'Lỗi phê duyệt';
          }
        }
        clearPendingCountCache();
        setBulkApproving(false);
        setBulkProgress(0);
        setSelectedRequestIds(failedIds);
        if (!failedIds.length) {
          toast.success(`Đã phê duyệt thành công ${ok}/${ids.length} đơn ✅`);
        } else {
          toast.error(`Phê duyệt ${ok}/${ids.length} đơn thành công, ${failedIds.length} đơn thất bại. Lỗi đầu tiên: ${firstError}`, { duration: 8000 });
        }
        loadData();
      }
    });
  };

  const handleConfirmReject = async () => {
    if (!rejectNote.trim()) {
      toast.error('Vui lòng nhập lý do từ chối');
      return;
    }

    setRejecting(true);
    try {
      const res = await api.put(`/requests/${rejectTarget._id}/reject`, { reviewer_note: rejectNote.trim() });
      toast.success(res.data?.message || 'Đã từ chối đơn! ❌');
      setRejectTarget(null);
      setRejectNote('');
      clearPendingCountCache();
      loadData();
    } catch (err) {
      toast.error(err?.response?.data?.error || 'Lỗi từ chối đơn');
    } finally {
      setRejecting(false);
    }
  };

  const handleRevert = (reqItem) => {
    setConfirm({
      title: 'Hoàn Tác Đơn Về Chờ Duyệt',
      message: `Bạn có chắc muốn hoàn tác đơn "${TYPE_CONFIG[reqItem.type]?.label || reqItem.type}" ngày ${formatDate(reqItem.start_date)}? (Hệ thống sẽ phục hồi nguyên vẹn 100% dữ liệu trước khi duyệt).`,
      confirmLabel: 'Hoàn tác ngay',
      danger: false,
      onConfirm: async () => {
        setConfirm(null);
        try {
          const res = await api.put(`/requests/${reqItem._id}/revert`);
          toast.success(res.data?.message || 'Đã hoàn tác đơn về trạng thái Chờ duyệt! 🔄');
          clearPendingCountCache();
          loadData();
        } catch (err) {
          toast.error(err?.response?.data?.error || 'Lỗi hoàn tác đơn');
        }
      }
    });
  };

  const handleDelete = (reqItem) => {
    setConfirm({
      title: 'Xóa Đơn Này?',
      message: `Bạn có chắc chắn muốn xóa hẳn đơn "${TYPE_CONFIG[reqItem.type]?.label || reqItem.type}" ngày ${formatDate(reqItem.start_date)}?`,
      confirmLabel: 'Xóa hẳn đơn',
      danger: true,
      onConfirm: async () => {
        setConfirm(null);
        try {
          const res = await api.delete(`/requests/${reqItem._id}`);
          toast.success(res.data?.message || 'Đã xóa đơn thành công! 🗑️');
          clearPendingCountCache();
          loadData();
        } catch (err) {
          toast.error(err?.response?.data?.error || 'Lỗi xóa đơn');
        }
      }
    });
  };

  // Overnight OT Approval Handlers (Admin Only)

  const handleQuickApproveOt = async (item) => {
    try {
      await api.put(`/attendance/${item.id}/approve-ot`, {
        approved_hours: item.ot_hours_proposed,
        reviewer_note: 'Admin duyệt số giờ OT đề xuất',
      });
      toast.success(`Đã duyệt ${item.ot_hours_proposed}h OT cho ${item.user_name}! ✅`);
      clearPendingCountCache();
      fetchPendingOt();
    } catch (err) {
      toast.error(err?.response?.data?.error || 'Lỗi phê duyệt OT.');
    }
  };

  const handleOpenAdjustOtModal = (item) => {
    setOtReviewModal({ item, mode: 'adjust' });
    setOtHoursInput(String(item.ot_hours_proposed));
    setOtAdjustmentReason('');
    setOtReviewerNote('Admin điều chỉnh số giờ OT ca xuyên ngày');
  };

  const handleOpenRejectOtModal = (item) => {
    setOtReviewModal({ item, mode: 'reject' });
    setOtReviewerNote('Không đủ điều kiện tính OT ca xuyên ngày');
  };

  const handleSubmitOtReview = async () => {
    if (!otReviewModal) return;
    const { item, mode } = otReviewModal;
    setSubmittingOt(true);

    try {
      if (mode === 'adjust') {
        const numHours = parseFloat(otHoursInput);
        if (isNaN(numHours) || numHours < 0) {
          toast.error('Số giờ OT không hợp lệ.');
          setSubmittingOt(false);
          return;
        }
        if (Math.abs(numHours - (item.ot_hours_proposed || 0)) > 0.05 && !otAdjustmentReason.trim()) {
          toast.error('Vui lòng nhập lý do khi điều chỉnh số giờ OT khác với đề xuất.');
          setSubmittingOt(false);
          return;
        }
        await api.put(`/attendance/${item.id}/approve-ot`, {
          approved_hours: numHours,
          adjustment_reason: otAdjustmentReason.trim(),
          reviewer_note: otReviewerNote.trim(),
        });
        toast.success(`Đã duyệt ${numHours}h OT cho ${item.user_name}! ✅`);
      } else {
        await api.put(`/attendance/${item.id}/reject-ot`, {
          reviewer_note: otReviewerNote.trim() || 'Admin từ chối OT ca xuyên ngày',
        });
        toast.success(`Đã từ chối OT ca xuyên ngày của ${item.user_name}! ❌`);
      }
      setOtReviewModal(null);
      clearPendingCountCache();
      fetchPendingOt();
    } catch (err) {
      toast.error(err?.response?.data?.error || 'Lỗi xử lý OT.');
    } finally {
      setSubmittingOt(false);
    }
  };

  // Flagged verification handlers
  const handleVerifyFlagged = async (recordId, action, reviewerNote = '') => {
    try {
      setVerifyingId(recordId);
      const res = await api.put(`/attendance/flagged/verify/${recordId}`, {
        action,
        reviewer_note: reviewerNote || (action === 'approve' ? 'Đã phê duyệt ca chấm công hợp lệ' : 'Đã từ chối ca')
      });
      toast.success(res.data?.message || (action === 'approve' ? 'Đã duyệt ca & tin cậy thiết bị! ✅' : 'Đã xử lý ca!'));
      clearPendingCountCache();
      fetchFlagged();
    } catch (err) {
      toast.error(err?.response?.data?.error || 'Lỗi xử lý ca chấm công');
    } finally {
      setVerifyingId(null);
    }
  };

  const handleConfirmRejectFlagged = async () => {
    if (!rejectFlaggedTarget) return;
    try {
      setVerifyingId(rejectFlaggedTarget._id);
      const res = await api.put(`/attendance/flagged/verify/${rejectFlaggedTarget._id}`, {
        action: 'reject',
        reviewer_note: rejectFlaggedReason.trim() || 'Nghi vấn ca chấm công không hợp lệ',
        allow_recheckin: allowRecheckin
      });
      toast.success(res.data?.message || 'Đã từ chối ca chấm công! ❌');
      setRejectFlaggedTarget(null);
      setRejectFlaggedReason('');
      setAllowRecheckin(false);
      clearPendingCountCache();
      fetchFlagged();
    } catch (err) {
      toast.error(err?.response?.data?.error || 'Lỗi xử lý từ chối ca');
    } finally {
      setVerifyingId(null);
    }
  };

  // Filtered requests list
  const currentBaseList = useMemo(() => {
    if (tab === 'mine') {
      // Gộp đơn của mình + đơn ĐÃ DUYỆT của đồng nghiệp trong tháng (server đã ẩn lý do nhạy cảm)
      const mineIds = new Set(mineList.map(r => String(r.id || r._id)));
      const others = (companyList || []).filter(r => !mineIds.has(String(r.id || r._id)));
      return [...mineList, ...others].sort((a, b) => String(b.start_date || '').localeCompare(String(a.start_date || '')));
    }
    if (tab === 'pending') return pendingList.filter(r => r.status === 'pending');
    if (tab === 'history') return pendingList.filter(r => r.status !== 'pending');
    return [];
  }, [tab, mineList, pendingList, companyList]);

  const filteredRequests = useMemo(() => {
    return currentBaseList.filter(r => {
      // Status filter
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      // Type filter
      if (typeFilter !== 'all' && r.type !== typeFilter) return false;
      // Month filter
      if (monthFilter && r.start_date && !r.start_date.startsWith(monthFilter)) return false;
      // Search
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const match =
          r.user_name?.toLowerCase().includes(q) ||
          r.user_code?.toLowerCase().includes(q) ||
          r.reason?.toLowerCase().includes(q) ||
          r.project_name?.toLowerCase().includes(q) ||
          r.proposed_vehicle_info?.toLowerCase().includes(q) ||
          TYPE_CONFIG[r.type]?.label?.toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [currentBaseList, statusFilter, typeFilter, monthFilter, search]);

  // Counts
  const pendingCountTotal = useMemo(() => pendingList.filter(r => r.status === 'pending').length, [pendingList]);
  const myPendingCount = useMemo(() => mineList.filter(r => r.status === 'pending').length, [mineList]);

  return (
    <div className="page">
      {/* 1. Header & Main Action Controls */}
      <div className="header">
        <div className="header__inner">
          <div className="header__title">Quản Lý Đơn Từ & Giải Trình</div>
          <div className="page-header-actions" style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <button
              onClick={() => setShowGuidelineModal(true)}
              className="btn btn--ghost"
              style={{ padding: '7px 12px', fontSize: '12.5px', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '6px' }}
              title="Xem bảng quy định 16 loại đơn từ và thời hạn nộp"
            >
              <Info size={16} /> Xem quy định
            </button>
            <button
              onClick={() => setShowForm(true)}
              className="btn btn--primary"
              style={{ padding: '7px 16px', fontSize: '13px', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '6px' }}
            >
              <Plus size={16} /> Tạo đơn mới
            </button>
            <HeaderActions />
          </div>
        </div>
      </div>

      <div className="container" style={{ paddingTop: '14px' }}>
        {/* 2. Structured Tab Bar */}
        <div style={{ display: 'flex', gap: '6px', marginBottom: '14px', background: 'var(--bg-input)', padding: '4px', borderRadius: '12px', border: '1px solid var(--border)' }}>
          <button
            onClick={() => { setTab('mine'); setStatusFilter('all'); }}
            style={{
              flex: 1, padding: '9px 10px', border: 'none', borderRadius: '9px', fontSize: '13px', fontWeight: 700, cursor: 'pointer',
              background: tab === 'mine' ? 'var(--bg-card)' : 'transparent',
              color: tab === 'mine' ? 'var(--primary)' : 'var(--text-secondary)',
              boxShadow: tab === 'mine' ? 'var(--shadow-xs)' : 'none',
              transition: 'all 0.15s',
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px'
            }}
          >
            <span>📝 Đơn của tôi</span>
            {myPendingCount > 0 && <span className="badge badge--warning" style={{ fontSize: '10px', padding: '1px 6px' }}>{myPendingCount}</span>}
          </button>

          {isManager && (
            <button
              onClick={() => { setTab('pending'); setStatusFilter('all'); }}
              style={{
                flex: 1, padding: '9px 10px', border: 'none', borderRadius: '9px', fontSize: '13px', fontWeight: 700, cursor: 'pointer',
                background: tab === 'pending' ? 'var(--bg-card)' : 'transparent',
                color: tab === 'pending' ? 'var(--yellow)' : 'var(--text-secondary)',
                boxShadow: tab === 'pending' ? 'var(--shadow-xs)' : 'none',
                transition: 'all 0.15s',
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px'
              }}
            >
              <span>⏳ Cần duyệt</span>
              {pendingCountTotal > 0 && <span className="badge badge--warning" style={{ fontSize: '10px', padding: '1px 6px' }}>{pendingCountTotal}</span>}
            </button>
          )}

          {isManager && (
            <button
              onClick={() => { setTab('history'); setStatusFilter('all'); }}
              style={{
                flex: 1, padding: '9px 10px', border: 'none', borderRadius: '9px', fontSize: '13px', fontWeight: 700, cursor: 'pointer',
                background: tab === 'history' ? 'var(--bg-card)' : 'transparent',
                color: tab === 'history' ? 'var(--primary)' : 'var(--text-secondary)',
                boxShadow: tab === 'history' ? 'var(--shadow-xs)' : 'none',
                transition: 'all 0.15s'
              }}
            >
              📜 Lịch sử xử lý
            </button>
          )}

          {isManager && (
            <button
              onClick={() => { if (tab === 'flagged') fetchFlagged(); else setTab('flagged'); }}
              style={{
                flex: 1, padding: '9px 10px', border: 'none', borderRadius: '9px', fontSize: '13px', fontWeight: 700, cursor: 'pointer',
                background: tab === 'flagged' ? 'var(--bg-card)' : 'transparent',
                color: tab === 'flagged' ? 'var(--yellow)' : 'var(--text-secondary)',
                boxShadow: tab === 'flagged' ? 'var(--shadow-xs)' : 'none',
                transition: 'all 0.15s',
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px'
              }}
            >
              <span>🛡️ Cảnh báo & Selfie</span>
              {flaggedCounts.pending > 0 && <span className="badge badge--warning" style={{ fontSize: '10px', padding: '1px 6px' }}>{flaggedCounts.pending}</span>}
            </button>
          )}

          {isAdmin && (
            <button
              onClick={() => { if (tab === 'overnight_ot') fetchPendingOt(); else setTab('overnight_ot'); }}
              style={{
                flex: 1, padding: '9px 10px', border: 'none', borderRadius: '9px', fontSize: '13px', fontWeight: 700, cursor: 'pointer',
                background: tab === 'overnight_ot' ? 'var(--bg-card)' : 'transparent',
                color: tab === 'overnight_ot' ? 'var(--yellow)' : 'var(--text-secondary)',
                boxShadow: tab === 'overnight_ot' ? 'var(--shadow-xs)' : 'none',
                transition: 'all 0.15s',
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px'
              }}
            >
              <span>🌙 Duyệt OT</span>
              {pendingOtList.length > 0 && <span className="badge badge--warning" style={{ fontSize: '10px', padding: '1px 6px' }}>{pendingOtList.length}</span>}
            </button>
          )}
        </div>

        {/* 3. Tab Content */}
        {tab === 'flagged' ? (
          /* =========================================================================
             FLAGGED ATTENDANCE VERIFICATION MODULE (Component Hóa)
             ========================================================================= */
          <FlaggedVerificationTab
            flaggedSearch={flaggedSearch}
            setFlaggedSearch={setFlaggedSearch}
            fetchFlagged={fetchFlagged}
            flaggedLoading={flaggedLoading}
            flaggedCounts={flaggedCounts}
            flaggedTab={flaggedTab}
            setFlaggedTab={setFlaggedTab}
            flaggedList={flaggedList}
            selfieCacheRef={selfieCacheRef}
            failedSelfieRef={failedSelfieRef}
            setFlaggedList={setFlaggedList}
            selfieLoadingId={selfieLoadingId}
            handleOpenSelfiePhoto={handleOpenSelfiePhoto}
            handleVerifyFlagged={handleVerifyFlagged}
            setRejectFlaggedTarget={setRejectFlaggedTarget}
            setRejectFlaggedReason={setRejectFlaggedReason}
            setAllowRecheckin={setAllowRecheckin}
            verifyingId={verifyingId}
            formatDate={formatDate}
            isAdmin={isAdmin}
          />
        ) : tab === 'overnight_ot' ? (
          /* =========================================================================
             OVERNIGHT SHIFT OT APPROVAL MODULE (ADMIN ONLY)
             ========================================================================= */
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '15px', fontWeight: 800, color: 'var(--text)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  🌙 Phê Duyệt OT Ca Làm Việc Xuyên Ngày
                </h3>
                <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '2px' }}>
                  Chỉ Quản trị viên (Admin) mới có quyền duyệt số giờ tăng ca cho các ca làm việc kết thúc vào ngày hôm sau.
                </div>
              </div>
              <button onClick={fetchPendingOt} className="btn btn--secondary" style={{ padding: '7px 12px', fontSize: '12px' }}>
                <RotateCcw size={14} /> Làm mới
              </button>
            </div>

            {loadingPendingOt ? (
              <div style={{ textAlign: 'center', padding: '40px', color: 'var(--text-secondary)' }}>
                Đang tải danh sách OT chờ duyệt...
              </div>
            ) : pendingOtList.length === 0 ? (
              <div className="card" style={{ textAlign: 'center', padding: '48px 20px' }}>
                <div style={{ fontSize: '36px', marginBottom: '10px' }}>🎉</div>
                <div style={{ fontWeight: 800, fontSize: '15px', color: 'var(--text)' }}>Không có ca OT xuyên ngày nào chờ duyệt</div>
                <div style={{ fontSize: '12.5px', color: 'var(--text-secondary)', marginTop: '4px' }}>
                  Tất cả các ca làm việc xuyên ngày đều đã được kiểm tra và xử lý xong.
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {pendingOtList.map(item => (
                  <div key={item.id} className="card animate-fade-in" style={{ padding: '16px', border: '1px solid var(--border)', borderRadius: '12px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px' }}>
                      <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                        <div style={{
                          width: '42px', height: '42px', borderRadius: '50%', background: 'var(--primary-soft)',
                          color: 'var(--primary)', display: 'flex', alignItems: 'center', justifyContent: 'center',
                          fontWeight: 800, fontSize: '14px', flexShrink: 0
                        }}>
                          {item.user_avatar ? (
                            <img src={item.user_avatar} alt="" style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover' }} />
                          ) : (
                            item.user_name?.[0]?.toUpperCase() || 'N'
                          )}
                        </div>
                        <div>
                          <div style={{ fontWeight: 800, fontSize: '14px', color: 'var(--text)' }}>
                            {item.user_name} <span style={{ fontSize: '12px', color: 'var(--text-muted)', fontWeight: 500 }}>({item.user_code})</span>
                          </div>
                          <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '2px', display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                            <span>📅 Ca ngày: <strong>{formatDate(item.date)}</strong></span>
                            <span>•</span>
                            <span>⏱️ <strong>{formatTime(item.check_in_time)}</strong> ➔ <strong>{formatTime(item.check_out_time)}</strong> (+1 ngày)</span>
                            <span>•</span>
                            <span>⏳ Tổng làm: <strong>{item.total_hours}h</strong></span>
                          </div>
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <div style={{ textAlign: 'right' }}>
                          <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>OT đề xuất</div>
                          <div style={{ fontSize: '16px', fontWeight: 800, color: 'var(--yellow)' }}>
                            {item.ot_hours_proposed} giờ
                          </div>
                        </div>
                      </div>
                    </div>

                    <div style={{ marginTop: '12px', paddingTop: '10px', borderTop: '1px solid var(--border-muted)', display: 'flex', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap' }}>
                      <button
                        onClick={() => handleOpenRejectOtModal(item)}
                        className="btn btn--ghost"
                        style={{ color: 'var(--red)', fontSize: '12px', padding: '6px 12px', fontWeight: 700 }}
                      >
                        <X size={14} /> Từ chối OT (Giữ công)
                      </button>
                      <button
                        onClick={() => handleOpenAdjustOtModal(item)}
                        className="btn btn--secondary"
                        style={{ fontSize: '12px', padding: '6px 12px', fontWeight: 700 }}
                      >
                        ✏️ Sửa số giờ & Duyệt
                      </button>
                      <button
                        onClick={() => handleQuickApproveOt(item)}
                        className="btn btn--primary"
                        style={{ fontSize: '12px', padding: '6px 14px', fontWeight: 800 }}
                      >
                        <Check size={14} /> Duyệt {item.ot_hours_proposed}h OT
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          /* =========================================================================
             STANDARD REQUESTS TAB (MINE / PENDING / HISTORY)
             ========================================================================= */
          <div>
            {/* Unified Filter Toolbar */}
            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
              gap: '8px',
              marginBottom: '14px',
              background: 'var(--bg-card)',
              padding: '12px',
              borderRadius: '14px',
              border: '1px solid var(--border)'
            }}>
              {/* Search */}
              <div style={{ position: 'relative', gridColumn: 'span 2' }}>
                <Search size={14} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)', pointerEvents: 'none' }} />
                <input
                  type="text"
                  className="form-input"
                  style={{ paddingLeft: '30px', padding: '8px 10px 8px 30px', fontSize: '13px' }}
                  placeholder="Tìm theo tên, mã NV, lý do, dự án, xe..."
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                />
              </div>

              {/* Type Filter [16 loại đơn] */}
              <div>
                <select className="form-select" value={typeFilter} onChange={e => setTypeFilter(e.target.value)} style={{ padding: '8px 10px', fontSize: '12.5px' }}>
                  <option value="all">📂 Tất cả loại đơn</option>
                  {Object.entries(TYPE_CONFIG).map(([k, v]) => (
                    <option key={k} value={k}>{v.label}</option>
                  ))}
                </select>
              </div>

              {/* Status Filter (Only in Mine or History) */}
              {tab !== 'pending' && (
                <div>
                  <select className="form-select" value={statusFilter} onChange={e => setStatusFilter(e.target.value)} style={{ padding: '8px 10px', fontSize: '12.5px' }}>
                    <option value="all">📌 Tất cả trạng thái</option>
                    <option value="pending">⏳ Chờ duyệt</option>
                    <option value="approved">✅ Đã duyệt</option>
                    <option value="rejected">❌ Từ chối</option>
                  </select>
                </div>
              )}

              {/* Month Filter */}
              <div>
                <input
                  type="month"
                  className="form-input"
                  value={monthFilter}
                  onChange={e => setMonthFilter(e.target.value)}
                  style={{ padding: '7px 10px', fontSize: '12.5px' }}
                  title="Lọc theo tháng áp dụng"
                />
              </div>

              {/* Reset filter button if any active */}
              {(typeFilter !== 'all' || statusFilter !== 'all' || monthFilter || search) && (
                <div style={{ display: 'flex', alignItems: 'center' }}>
                  <button
                    onClick={() => { setTypeFilter('all'); setStatusFilter('all'); setMonthFilter(''); setSearch(''); }}
                    className="btn btn--ghost btn--full"
                    style={{ padding: '7px 10px', fontSize: '12px', color: 'var(--text-muted)' }}
                  >
                    Xóa bộ lọc ✕
                  </button>
                </div>
              )}
            </div>

            {/* List Rendering */}
            {tab === 'pending' && selectedRequestIds.length > 0 && (
              <div style={{ position: 'sticky', top: '64px', zIndex: 30, display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', background: 'var(--bg-card)', border: '1px solid var(--primary)', borderRadius: '12px', padding: '10px 12px', marginBottom: '12px', boxShadow: 'var(--shadow-md)' }}>
                <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--text)' }}>
                  Đã chọn {selectedRequestIds.length} đơn
                </span>
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={bulkApproving}
                  onClick={handleApproveSelected}
                  style={{ flex: 1, minWidth: '180px', fontWeight: 700 }}
                >
                  {bulkApproving
                    ? `Đang phê duyệt ${bulkProgress}/${selectedRequestIds.length}...`
                    : `Phê duyệt các đơn đã tích (${selectedRequestIds.length})`}
                </button>
                <button
                  type="button"
                  className="btn btn--ghost"
                  disabled={bulkApproving}
                  onClick={() => setSelectedRequestIds([])}
                >
                  Bỏ chọn
                </button>
              </div>
            )}
            {loading ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {[1, 2, 3].map(i => <div key={i} className="skeleton-card" style={{ height: '110px', borderRadius: '14px' }} />)}
              </div>
            ) : filteredRequests.length === 0 ? (
              <div className="empty-state" style={{ padding: '36px 20px', borderRadius: '16px', background: 'var(--bg-card)', border: '1px solid var(--border)', textAlign: 'center' }}>
                <div style={{ width: '54px', height: '54px', borderRadius: '14px', background: 'var(--primary-soft)', color: 'var(--primary)', display: 'grid', placeItems: 'center', margin: '0 auto 12px' }}>
                  <FileText size={28} />
                </div>
                <div style={{ fontSize: '16px', fontWeight: 800, color: 'var(--text)', marginBottom: '6px' }}>
                  Không tìm thấy đơn từ nào phù hợp
                </div>
                <div style={{ fontSize: '13px', color: 'var(--text-muted)', maxWidth: '420px', margin: '0 auto 16px', lineHeight: 1.5 }}>
                  Thử thay đổi bộ lọc tìm kiếm hoặc tạo một đơn mới.
                </div>
                <button type="button" onClick={() => setShowForm(true)} className="btn btn--primary" style={{ padding: '8px 18px', fontSize: '13px' }}>
                  <Plus size={15} /> Tạo đơn mới ngay
                </button>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {filteredRequests.map(r => {
                  const typeCfg = TYPE_CONFIG[r.type] || TYPE_CONFIG.other;
                  const statusCfg = STATUS_CONFIG[r.status] || STATUS_CONFIG.pending;
                  const displayName = r.user_name || user?.full_name || 'Nhân viên';
                  // Chỉ đơn của chính mình mới có quyền hủy (bảng công khai gộp chung danh sách)
                  const isOwner = r.user_id === user?._id || r.user_id?._id === user?._id;
                  const canManage = isManager && (isAdmin || r.user_id?.role !== 'admin');

                  return (
                    <div
                      key={r._id}
                      className="card animate-fade-in"
                      style={{
                        padding: '16px',
                        borderLeft: `4px solid ${statusCfg.border}`,
                        background: 'var(--bg-card)',
                        borderRadius: '14px',
                        boxShadow: 'var(--shadow-xs)'
                      }}
                    >
                      {/* Header Row */}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                          {tab === 'pending' && r.status === 'pending' && canManage && (
                            <label
                              style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minWidth: '44px', minHeight: '44px', margin: '-10px 2px -10px -6px', cursor: 'pointer' }}
                              title="Chọn để phê duyệt hàng loạt"
                            >
                              <input
                                type="checkbox"
                                checked={selectedRequestIds.includes(r._id)}
                                onChange={(e) => toggleRequestSelection(r._id, e.target.checked)}
                                aria-label={`Chọn đơn ${typeCfg.label} của ${displayName} ngày ${formatDate(r.start_date)} để phê duyệt hàng loạt`}
                                style={{ width: '20px', height: '20px', accentColor: 'var(--primary)' }}
                              />
                            </label>
                          )}
                          <span style={{
                            fontSize: '12px', fontWeight: 800, color: typeCfg.color, background: typeCfg.bg,
                            padding: '3px 8px', borderRadius: '6px', border: `1px solid ${typeCfg.color}22`
                          }}>
                            {typeCfg.label}
                          </span>
                          <span style={{ fontSize: '13.5px', fontWeight: 800, color: 'var(--text)' }}>
                            {displayName} {r.user_code ? `(#${r.user_code})` : ''}
                          </span>
                        </div>

                        <span className={`badge ${statusCfg.cls}`} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '4px 8px', fontSize: '11.5px' }}>
                          {statusCfg.icon} {statusCfg.label}
                        </span>
                      </div>

                      {/* Vehicle Info Box if vehicle_update */}
                      {r.type === 'vehicle_update' && (
                        <div style={{
                          background: 'var(--primary-soft)',
                          border: '1px solid rgba(59, 130, 246, 0.3)',
                          borderRadius: '8px', padding: '10px 12px', margin: '6px 0 8px 0'
                        }}>
                          <div style={{ fontSize: '11px', fontWeight: 800, color: 'var(--primary)', marginBottom: '3px' }}>
                            🛵 THÔNG TIN XE ĐỀ XUẤT ĐĂNG KÝ:
                          </div>
                          <div style={{ fontSize: '13.5px', fontWeight: 800, color: 'var(--text)' }}>
                            {r.proposed_vehicle_info || 'Không sử dụng xe'}
                          </div>
                          <div style={{ fontSize: '11.5px', color: 'var(--text-secondary)', marginTop: '2px' }}>
                            🏢 Nơi gửi: <strong>{r.proposed_parking_location || 'Tòa 17T10 Nguyễn Thị Định'}</strong>
                          </div>
                        </div>
                      )}

                      {/* Reason Description — đơn nhạy cảm của đồng nghiệp bị server ẩn lý do */}
                      {r.reason_hidden ? (
                        <div style={{ fontSize: '12.5px', color: 'var(--text-muted)', fontStyle: 'italic', margin: '6px 0 8px 0', background: 'var(--bg-raised)', padding: '8px 12px', borderRadius: '8px' }}>
                          🔒 Lý do được bảo mật
                        </div>
                      ) : r.reason ? (
                        <div style={{ fontSize: '13px', color: 'var(--text)', fontWeight: 500, margin: '6px 0 8px 0', lineHeight: 1.5, background: 'var(--bg-raised)', padding: '8px 12px', borderRadius: '8px' }}>
                          💬 "{r.reason}"
                        </div>
                      ) : null}

                      {/* Lý do cụ thể VR/TS + badge cảnh báo thời hạn (không chặn duyệt) */}
                      {(r.reason_category_label || r.out_of_explanation_window || r.late_notice) && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', margin: '0 0 8px 0' }}>
                          {r.reason_category_label && (
                            <span className="badge badge--warning" style={{ fontSize: '11px', padding: '3px 8px' }}>
                              📎 {r.reason_category_label}
                            </span>
                          )}
                          {r.out_of_explanation_window && (
                            <span className="badge badge--warning" style={{ fontSize: '11px', padding: '3px 8px' }}>
                              ⚠️ Quá hạn giải trình 07 ngày
                            </span>
                          )}
                          {r.late_notice && (
                            <span className="badge badge--warning" style={{ fontSize: '11px', padding: '3px 8px' }}>
                              ⚠️ Báo muộn (dưới 02 ngày)
                            </span>
                          )}
                        </div>
                      )}

                      {/* Attachment Photo Thumbnail */}
                      {(r.has_attachment || r.attachment_url) && (
                        <div style={{ margin: '8px 0', display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <button
                            type="button"
                            aria-label={`Xem ảnh minh chứng đính kèm của ${displayName}`}
                            onClick={() => handleOpenRequestAttachment(r, displayName)}
                            disabled={attachmentLoadingId === String(r._id || r.id)}
                            className="btn btn--ghost"
                            style={{ padding: '8px 12px', color: 'var(--primary)', fontWeight: 700 }}
                            title="Tải và mở ảnh minh chứng"
                          >
                            <Camera size={16} />
                            {attachmentLoadingId === String(r._id || r.id) ? 'Đang tải ảnh...' : 'Xem ảnh minh chứng'}
                          </button>
                          <div style={{ fontSize: '11.5px', color: 'var(--primary)', fontWeight: 600 }}>
                            Ảnh chỉ tải khi bạn bấm xem
                          </div>
                        </div>
                      )}

                      {/* Date & Project Information */}
                      <div style={{ display: 'flex', gap: '12px', fontSize: '11.5px', color: 'var(--text-muted)', flexWrap: 'wrap', marginTop: '6px' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                          📅 {formatDate(r.start_date)} {r.end_date && r.end_date !== r.start_date ? `→ ${formatDate(r.end_date)}` : ''}
                        </span>
                        {r.start_time && (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                            ⏰ {r.start_time} {r.end_time && `- ${r.end_time}`}
                          </span>
                        )}
                        {r.project_name && (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', color: 'var(--primary)', fontWeight: 600 }}>
                            🏗️ Dự án: {r.project_name}
                          </span>
                        )}
                      </div>

                      {/* Reviewer Note */}
                      {r.reviewer_note && (
                        <div style={{ fontSize: '12px', color: 'var(--text-secondary)', background: 'var(--bg-raised)', padding: '6px 10px', borderRadius: '6px', border: '1px solid var(--border)', marginTop: '8px' }}>
                          💬 <strong>Phản hồi quản lý:</strong> {r.reviewer_note}
                        </div>
                      )}

                      {/* Action Bar */}
                      <div style={{ marginTop: '12px', paddingTop: '10px', borderTop: '1px solid var(--border-muted)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', gap: '8px', flex: 1, minWidth: '220px' }}>
                          {/* Pending approvals */}
                          {tab === 'pending' && r.status === 'pending' && canManage && (
                            <>
                              <button
                                onClick={() => handleApprove(r._id)}
                                className="btn btn--primary"
                                style={{ flex: 1, fontSize: '12px', padding: '7px 12px', fontWeight: 700 }}
                              >
                                <Check size={14} /> Phê duyệt
                              </button>
                              <button
                                onClick={() => { setRejectTarget(r); setRejectNote(''); }}
                                className="btn btn--ghost"
                                style={{ flex: 1, fontSize: '12px', padding: '7px 12px', color: 'var(--red)', fontWeight: 600 }}
                              >
                                <X size={14} /> Từ chối
                              </button>
                            </>
                          )}

                          {/* Revert in History */}
                          {tab === 'history' && canManage && (
                            <button
                              onClick={() => handleRevert(r)}
                              className="btn btn--ghost"
                              style={{ fontSize: '12px', padding: '6px 12px', color: 'var(--primary)', fontWeight: 700 }}
                            >
                              <RotateCcw size={14} /> Hoàn tác về chờ duyệt
                            </button>
                          )}
                        </div>

                        {/* Delete Action */}
                        <div>
                          {(isOwner || (isManager && tab !== 'mine')) && (
                            <button
                              onClick={() => handleDelete(r)}
                              className="btn btn--ghost"
                              style={{ padding: '6px 10px', fontSize: '11.5px', color: 'var(--red)' }}
                              title="Xóa đơn này"
                            >
                              <Trash2 size={13} /> {isOwner ? 'Hủy đơn' : 'Xóa'}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
                {requestPagination.totalPages > 1 && (
                  <div className="card" style={{ padding: '10px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
                    <button type="button" className="btn btn--ghost" disabled={requestPage <= 1 || loading} onClick={() => setRequestPage(page => Math.max(1, page - 1))}>
                      ‹ Trang trước
                    </button>
                    <span style={{ fontSize: '12px', color: 'var(--text-secondary)', fontWeight: 700 }}>
                      Trang {requestPagination.page} / {requestPagination.totalPages} · {requestPagination.total} đơn
                    </span>
                    <button type="button" className="btn btn--ghost" disabled={requestPage >= requestPagination.totalPages || loading} onClick={() => setRequestPage(page => page + 1)}>
                      Trang sau ›
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 4. MODAL: XEM QUY ĐỊNH 16 LOẠI ĐƠN TỪ */}
      {showGuidelineModal && (
        <div className="modal-overlay" onClick={() => setShowGuidelineModal(false)}>
          <div
            className="modal-sheet animate-slide-up"
            onClick={e => e.stopPropagation()}
            style={{
              maxWidth: '820px', width: '95vw', maxHeight: '90vh',
              overflowY: 'auto', margin: 'auto', borderRadius: '16px', padding: '22px 26px'
            }}
          >
            <div className="modal-sheet__handle" />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid var(--border-muted)', paddingBottom: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div style={{ width: '38px', height: '38px', borderRadius: '10px', background: 'var(--primary-soft)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <FileText size={22} color="var(--primary)" />
                </div>
                <div>
                  <h3 style={{ fontSize: '18px', fontWeight: 800, color: 'var(--text)', margin: 0 }}>Quy Định & Thời Hạn Đơn Từ</h3>
                  <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Theo Quy chế tiền lương ET-HR-2027</div>
                </div>
              </div>
              <button onClick={() => setShowGuidelineModal(false)} className="btn btn--ghost" style={{ padding: '6px 10px', borderRadius: '8px' }} aria-label="Đóng">
                <X size={20} />
              </button>
            </div>

            {REQUEST_GROUPS.map(group => {
              const entries = Object.entries(guidelines).filter(([key]) => (TYPE_CONFIG[key]?.group || 'other') === group.key);
              if (entries.length === 0) return null;
              return (
                <div key={group.key} style={{ marginBottom: '18px' }}>
                  <div style={{ fontSize: '13px', fontWeight: 800, color: 'var(--text)', marginBottom: '10px', paddingBottom: '6px', borderBottom: '1px solid var(--border-muted)' }}>
                    {group.label}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '12px' }}>
                    {entries.map(([key, g]) => (
                      <div key={key} style={{ background: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: '12px', padding: '14px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontSize: '12.5px', fontWeight: 800, color: g.color, background: g.bg, padding: '3px 8px', borderRadius: '6px', border: `1px solid ${g.color}33` }}>
                            {g.label}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setType(key);
                              setReasonCategory('');
                              setSubmitWarnings([]);
                              setShowGuidelineModal(false);
                              setShowForm(true);
                            }}
                            className="btn btn--ghost"
                            style={{ fontSize: '11px', padding: '3px 8px', color: 'var(--primary)' }}
                          >
                            + Tạo đơn này
                          </button>
                        </div>
                        <div style={{ fontSize: '12.5px', color: 'var(--text)', fontWeight: 600 }}>{g.desc}</div>
                        <div style={{ fontSize: '11.5px', color: 'var(--text-secondary)' }}>
                          ⏰ <strong>Thời điểm:</strong> {g.timing}
                        </div>
                        <div style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                          📌 <strong>Yêu cầu:</strong> {g.requirement}
                        </div>
                        <div style={{ fontSize: '11px', color: 'var(--primary)', background: 'var(--primary-soft)', padding: '4px 8px', borderRadius: '6px' }}>
                          ⚡ {g.impact}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}

            {isAdmin && (
              <div style={{ display: 'flex', justifyContent: 'flex-end', borderTop: '1px solid var(--border-muted)', paddingTop: '14px' }}>
                <button
                  type="button"
                  onClick={() => {
                    setShowGuidelineModal(false);
                    setDraftGuidelines(guidelines);
                    setShowEditGuidelinesModal(true);
                  }}
                  className="btn btn--ghost"
                  style={{ fontSize: '12.5px', color: 'var(--primary)', display: 'flex', alignItems: 'center', gap: '6px' }}
                >
                  <Edit2 size={14} /> Chỉnh sửa nội dung quy định
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 5. MODAL TẠO ĐƠN MỚI ĐỘNG (DYNAMIC CREATE REQUEST) */}
      {showForm && (
        <div className="modal-overlay" onClick={() => setShowForm(false)}>
          <div
            className="modal-sheet animate-slide-up"
            onClick={e => e.stopPropagation()}
            style={{
              maxWidth: '620px', width: '95vw', maxHeight: '90vh',
              overflowY: 'auto', margin: 'auto', borderRadius: '16px', padding: '22px 26px'
            }}
          >
            <div className="modal-sheet__handle" />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid var(--border-muted)', paddingBottom: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div style={{ width: '38px', height: '38px', borderRadius: '10px', background: 'var(--primary-soft)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <Sparkles size={22} color="var(--primary)" />
                </div>
                <div>
                  <h3 style={{ fontSize: '18px', fontWeight: 800, color: 'var(--text)', margin: 0 }}>Tạo Đơn Từ Mới</h3>
                  <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Gửi đơn xin nghỉ phép, giải trình đi muộn, làm ngoài giờ (OT)...</div>
                </div>
              </div>
              <button onClick={() => setShowForm(false)} className="btn btn--ghost" style={{ padding: '6px 10px', borderRadius: '8px' }} aria-label="Đóng">
                <X size={20} />
              </button>
            </div>

            {/* Request Type Selector — 3 nhóm theo Quy chế + nhóm Khác */}
            <div className="form-group" style={{ marginBottom: '12px' }}>
              <label className="form-label" style={{ fontWeight: 700 }}>Loại đơn cần gửi *</label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {REQUEST_GROUPS.map(group => {
                  const items = Object.entries(TYPE_CONFIG).filter(([, v]) => v.group === group.key);
                  if (items.length === 0) return null;
                  const isGtGroup = group.key === 'attendance';
                  const gtSelected = EXPLANATION_TYPES.includes(type);
                  return (
                    <div key={group.key} role="group" aria-label={group.label}>
                      <div style={{ fontSize: '11px', fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '6px' }}>
                        {group.label}
                      </div>
                      {isGtGroup ? (
                        <>
                          <button
                            type="button"
                            aria-pressed={gtSelected}
                            onClick={() => {
                              setType('late');
                              setReasonCategory('');
                              setSubmitWarnings([]);
                            }}
                            style={{
                              width: '100%', textAlign: 'left', padding: '10px 12px', borderRadius: '10px', cursor: 'pointer',
                              border: `1.5px solid ${gtSelected ? 'var(--primary)' : 'var(--border)'}`,
                              background: gtSelected ? 'var(--primary-soft)' : 'var(--bg-raised)',
                              fontWeight: 700, fontSize: '13px', color: gtSelected ? 'var(--primary)' : 'var(--text)',
                            }}
                          >
                            📝 Giải trình công (GT)
                          </button>
                          {gtSelected && (
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px', marginTop: '6px' }}>
                              {GT_CASES.map(c => (
                                <button
                                  key={c.key}
                                  type="button"
                                  aria-pressed={type === c.key}
                                  onClick={() => { setType(c.key); setSubmitWarnings([]); }}
                                  style={{
                                    padding: '8px 6px', borderRadius: '8px', cursor: 'pointer', fontSize: '11.5px', fontWeight: 700,
                                    border: `1.5px solid ${type === c.key ? 'var(--yellow)' : 'var(--border)'}`,
                                    background: type === c.key ? 'var(--yellow-soft)' : 'var(--bg-card)',
                                    color: type === c.key ? 'var(--text)' : 'var(--text-secondary)',
                                  }}
                                >
                                  {TYPE_CONFIG[c.key].label}
                                </button>
                              ))}
                            </div>
                          )}
                          {items.filter(([k]) => !EXPLANATION_TYPES.includes(k)).map(([k, v]) => (
                            <button
                              key={k}
                              type="button"
                              aria-pressed={type === k}
                              onClick={() => { setType(k); setReasonCategory(''); setSubmitWarnings([]); }}
                              style={{
                                width: '100%', textAlign: 'left', marginTop: '6px', padding: '10px 12px', borderRadius: '10px', cursor: 'pointer',
                                border: `1.5px solid ${type === k ? v.color : 'var(--border)'}`,
                                background: type === k ? v.bg : 'var(--bg-raised)',
                                fontWeight: 700, fontSize: '13px', color: type === k ? v.color : 'var(--text)',
                              }}
                            >
                              {v.label}
                            </button>
                          ))}
                        </>
                      ) : (
                        items.map(([k, v]) => (
                          <button
                            key={k}
                            type="button"
                            aria-pressed={type === k}
                            onClick={() => { setType(k); setReasonCategory(''); setSubmitWarnings([]); }}
                            style={{
                              width: '100%', textAlign: 'left', marginBottom: '6px', padding: '10px 12px', borderRadius: '10px', cursor: 'pointer',
                              border: `1.5px solid ${type === k ? v.color : 'var(--border)'}`,
                              background: type === k ? v.bg : 'var(--bg-raised)',
                              fontWeight: 700, fontSize: '13px', color: type === k ? v.color : 'var(--text)',
                            }}
                          >
                            {v.label}
                          </button>
                        ))
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Mini guideline banner */}
            {(() => {
              const g = guidelines[type] || DEFAULT_REQUEST_GUIDELINES.other;
              return (
                <div style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: '10px', padding: '10px 14px', marginBottom: '14px', fontSize: '12px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                    <span style={{ fontWeight: 800, color: g.color }}>{g.label}</span>
                    <span style={{ color: 'var(--text-secondary)' }}>— {g.desc}</span>
                  </div>
                  <div style={{ color: 'var(--primary)', fontWeight: 600 }}>⚡ {g.impact}</div>
                </div>
              );
            })()}

            {/* DYNAMIC FORM PER TYPE */}
            {type === 'forgot_checkout' ? (
              <div style={{ background: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: '12px', padding: '14px', marginBottom: '14px' }}>
                <div style={{ fontSize: '13px', fontWeight: 800, color: 'var(--yellow)', marginBottom: '10px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  🚪 Bổ sung giờ ra (Checkout)
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '10px' }}>
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label" style={{ fontWeight: 700 }}>📅 Ngày ca bắt đầu *</label>
                    <input
                      type="date"
                      className="form-input"
                      value={startDate}
                      onChange={e => {
                        const newStart = e.target.value;
                        setStartDate(newStart);
                        setEndDate(isOvernightCheckout ? getNextDayString(newStart) : newStart);
                      }}
                      onClick={e => e.target.showPicker && e.target.showPicker()}
                    />
                  </div>
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label" style={{ fontWeight: 700 }}>⏱️ Giờ ra thực tế đề xuất *</label>
                    <input
                      type="time"
                      className="form-input"
                      value={endTime || startTime}
                      onChange={e => {
                        const newTime = e.target.value;
                        setEndTime(newTime);
                        setStartTime(newTime);
                        // Auto-detect rạng sáng hôm sau (00:00 - 06:00)
                        if (newTime && newTime < '06:00') {
                          setIsOvernightCheckout(true);
                          setEndDate(getNextDayString(startDate));
                        }
                      }}
                      onClick={e => e.target.showPicker && e.target.showPicker()}
                    />
                  </div>
                </div>

                {/* Tùy chọn checkout ngày hôm sau (+1 ngày) cho ca làm việc xuyên đêm */}
                <div style={{ marginBottom: '10px', padding: '10px 12px', borderRadius: '8px', background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: 700, color: isOvernightCheckout ? 'var(--primary)' : 'var(--text)' }}>
                    <input
                      type="checkbox"
                      checked={isOvernightCheckout}
                      onChange={e => {
                        const checked = e.target.checked;
                        setIsOvernightCheckout(checked);
                        setEndDate(checked ? getNextDayString(startDate) : startDate);
                      }}
                      style={{ width: '16px', height: '16px', cursor: 'pointer' }}
                    />
                    <span>🌙 Ca làm việc xuyên ngày (Checkout vào sáng/trưa hôm sau)</span>
                  </label>
                  {isOvernightCheckout && (
                    <div style={{ marginTop: '6px', fontSize: '12px', color: 'var(--primary)', fontWeight: 600 }}>
                      ➔ Ngày checkout thực tế ghi nhận: <strong>{endDate || getNextDayString(startDate)}</strong> (+1 ngày)
                    </div>
                  )}
                </div>

                <div style={{ fontSize: '11.5px', color: 'var(--text-secondary)', background: 'var(--bg-card)', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)' }}>
                  💡 <strong>Lưu ý:</strong> Đơn chỉ gửi thành công khi ngày làm việc đó bạn <strong>đã check-in</strong> nhưng <strong>chưa checkout</strong>. Đối với ca xuyên ngày, hệ thống sẽ tự động đối chiếu sang ngày hôm sau và tính OT cho khoảng thời gian sau 18:30 của ngày bắt đầu ca.
                </div>
              </div>
            ) : type === 'vehicle_update' ? (
              /* DEDICATED VEHICLE UPDATE FORM [P1 Bug Fix] */
              <div style={{ background: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: '12px', padding: '14px', marginBottom: '14px' }}>
                <div style={{ fontSize: '13px', fontWeight: 800, color: 'var(--primary)', marginBottom: '10px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Bike size={16} /> Thông tin phương tiện gửi xe mới
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '10px' }}>
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label" style={{ fontWeight: 700 }}>Biển số xe *</label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="VD: 29B1-123.45"
                      value={vehiclePlate}
                      onChange={e => setVehiclePlate(e.target.value)}
                    />
                  </div>
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label" style={{ fontWeight: 700 }}>Hãng & Dòng xe *</label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="VD: Honda Vision / Air Blade"
                      value={vehicleModel}
                      onChange={e => setVehicleModel(e.target.value)}
                    />
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '10px' }}>
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label" style={{ fontWeight: 700 }}>Màu sắc xe</label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="VD: Đen nhám / Trắng"
                      value={vehicleColor}
                      onChange={e => setVehicleColor(e.target.value)}
                    />
                  </div>
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label" style={{ fontWeight: 700 }}>Nơi gửi xe đề xuất *</label>
                    <select
                      className="form-select"
                      value={vehicleParkingLocation}
                      onChange={e => setVehicleParkingLocation(e.target.value)}
                    >
                      <option value="Tòa 17T10 Nguyễn Thị Định">Tòa 17T10 Nguyễn Thị Định</option>
                      <option value="Tòa 24T3 Hoàng Đạo Thúy">Tòa 24T3 Hoàng Đạo Thúy</option>
                      <option value="Bãi gửi xe ngoài">Bãi gửi xe ngoài</option>
                      <option value="Không gửi xe">Không gửi xe</option>
                    </select>
                  </div>
                </div>

                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label" style={{ fontWeight: 700 }}>Ngày bắt đầu áp dụng *</label>
                  <input
                    type="date"
                    className="form-input"
                    value={startDate}
                    onChange={e => setStartDate(e.target.value)}
                    onClick={e => e.target.showPicker && e.target.showPicker()}
                  />
                </div>
              </div>
            ) : (
              /* STANDARD DATE / TIME / PROJECT FIELDS */
              <>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '12px' }}>
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label" style={{ fontWeight: 700 }}>📅 Từ ngày *</label>
                    <input
                      type="date"
                      className="form-input"
                      value={startDate}
                      onChange={e => setStartDate(e.target.value)}
                      onClick={e => e.target.showPicker && e.target.showPicker()}
                    />
                  </div>
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label" style={{ fontWeight: 700 }}>📅 Đến ngày</label>
                    <input
                      type="date"
                      className="form-input"
                      value={endDate}
                      onChange={e => setEndDate(e.target.value)}
                      onClick={e => e.target.showPicker && e.target.showPicker()}
                    />
                  </div>
                </div>

                {['late', 'early_leave', 'overtime'].includes(type) && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '12px' }}>
                    <div className="form-group" style={{ margin: 0 }}>
                      <label className="form-label" style={{ fontWeight: 700 }}>⏱️ Từ giờ</label>
                      <input
                        type="time"
                        className="form-input"
                        value={startTime}
                        onChange={e => setStartTime(e.target.value)}
                        onClick={e => e.target.showPicker && e.target.showPicker()}
                      />
                    </div>
                    <div className="form-group" style={{ margin: 0 }}>
                      <label className="form-label" style={{ fontWeight: 700 }}>⏱️ Đến giờ</label>
                      <input
                        type="time"
                        className="form-input"
                        value={endTime}
                        onChange={e => {
                          const newEnd = e.target.value;
                          setEndTime(newEnd);
                          if (type === 'overtime' && newEnd && startTime && newEnd < startTime) {
                            setEndDate(getNextDayString(startDate));
                          }
                        }}
                        onClick={e => e.target.showPicker && e.target.showPicker()}
                      />
                    </div>
                  </div>
                )}

                {/* Project selector for OT & Business trips [P2 Bug Fix] */}
                {['business_trip', 'foreign_trip', 'overtime'].includes(type) && (
                  <div className="form-group" style={{ marginBottom: '12px' }}>
                    <label className="form-label" style={{ fontWeight: 700 }}>🏗️ Dự án / Công trình liên quan</label>
                    <select
                      className="form-select"
                      value={selectedProjectId}
                      disabled={projectsLoading}
                      onChange={e => setSelectedProjectId(e.target.value)}
                    >
                      <option value="">{projectsLoading ? 'Đang tải dự án...' : '-- Không gắn dự án --'}</option>
                      {projects.map(p => (
                        <option key={p._id} value={p._id}>{p.name} ({p.code || 'DA'})</option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Lý do cụ thể bắt buộc cho đơn VR/TS (Quy chế Đ.10) */}
                {REASON_CATEGORIES[type] && (
                  <div className="form-group" style={{ marginBottom: '12px' }}>
                    <label className="form-label" style={{ fontWeight: 700 }}>📎 Lý do cụ thể *</label>
                    <select
                      className="form-select"
                      value={reasonCategory}
                      onChange={e => setReasonCategory(e.target.value)}
                      aria-label="Chọn lý do cụ thể cho đơn nghỉ Hỷ/Tang/Việc riêng hoặc Thai sản"
                    >
                      <option value="">-- Chọn lý do cụ thể --</option>
                      {REASON_CATEGORIES[type].map(rc => (
                        <option key={rc.key} value={rc.key}>{rc.label}</option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Ca đêm: giờ bắt đầu & kết thúc bắt buộc (22h–06h, qua đêm nếu end < start) */}
                {type === 'night_shift' && (
                  <div style={{ background: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: '12px', padding: '12px', marginBottom: '12px' }}>
                    <div style={{ fontSize: '12px', fontWeight: 700, color: '#6366f1', marginBottom: '8px' }}>
                      🌙 Khung ca đêm 22h00–06h00
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                      <div className="form-group" style={{ margin: 0 }}>
                        <label className="form-label" style={{ fontWeight: 700 }}>⏱️ Giờ bắt đầu *</label>
                        <input
                          type="time"
                          className="form-input"
                          value={startTime}
                          onChange={e => setStartTime(e.target.value)}
                          onClick={e => e.target.showPicker && e.target.showPicker()}
                        />
                      </div>
                      <div className="form-group" style={{ margin: 0 }}>
                        <label className="form-label" style={{ fontWeight: 700 }}>⏱️ Giờ kết thúc *</label>
                        <input
                          type="time"
                          className="form-input"
                          value={endTime}
                          onChange={e => setEndTime(e.target.value)}
                          onClick={e => e.target.showPicker && e.target.showPicker()}
                        />
                      </div>
                    </div>
                    <div style={{ marginTop: '6px', fontSize: '11px', color: 'var(--text-secondary)' }}>
                      💡 Giờ kết thúc nhỏ hơn giờ bắt đầu = qua đêm.
                    </div>
                  </div>
                )}

                {/* Đổi ca/Nghỉ bù: khoảng ngày + giờ tùy chọn (đổi ca trong ngày) */}
                {type === 'compensatory_leave' && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '12px' }}>
                    <div className="form-group" style={{ margin: 0 }}>
                      <label className="form-label" style={{ fontWeight: 700 }}>⏱️ Từ giờ (tùy chọn)</label>
                      <input
                        type="time"
                        className="form-input"
                        value={startTime}
                        onChange={e => setStartTime(e.target.value)}
                        onClick={e => e.target.showPicker && e.target.showPicker()}
                      />
                    </div>
                    <div className="form-group" style={{ margin: 0 }}>
                      <label className="form-label" style={{ fontWeight: 700 }}>⏱️ Đến giờ (tùy chọn)</label>
                      <input
                        type="time"
                        className="form-input"
                        value={endTime}
                        onChange={e => setEndTime(e.target.value)}
                        onClick={e => e.target.showPicker && e.target.showPicker()}
                      />
                    </div>
                  </div>
                )}
              </>
            )}

            {/* Cảnh báo inline không chặn (thời hạn / định mức) */}
            {inlineWarnings.length > 0 && (
              <div style={{ background: 'var(--yellow-soft)', border: '1px solid var(--yellow)', borderRadius: '10px', padding: '10px 12px', marginBottom: '14px', fontSize: '12px', color: 'var(--text)', lineHeight: 1.5 }}>
                {inlineWarnings.map((w, i) => <div key={i}>{w}</div>)}
              </div>
            )}

            {/* Cảnh báo server trả về sau khi gửi (đơn vẫn được tạo) */}
            {submitWarnings.length > 0 && (
              <div style={{ background: 'var(--yellow-soft)', border: '1px solid var(--yellow)', borderRadius: '10px', padding: '10px 12px', marginBottom: '14px', fontSize: '12px', color: 'var(--text)', lineHeight: 1.5 }}>
                <div style={{ fontWeight: 800, marginBottom: '4px' }}>⚠️ Đơn đã gửi kèm cảnh báo:</div>
                {submitWarnings.map((w, i) => <div key={i}>• {w}</div>)}
              </div>
            )}

            {/* Reason */}
            <div className="form-group" style={{ marginBottom: '14px' }}>
              <label className="form-label" style={{ fontWeight: 700 }}>📝 Lý do cụ thể *</label>
              <textarea
                className="form-input"
                rows={3}
                value={reason}
                onChange={e => setReason(e.target.value)}
                placeholder="Nhập lý do xin nghỉ, giải trình đi muộn, nội dung công việc..."
              />
            </div>

            {/* Attachment image */}
            <div className="form-group" style={{ marginBottom: '18px' }}>
              <label className="form-label" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontWeight: 700 }}>
                <span>📸 Ảnh minh chứng đính kèm (Tùy chọn)</span>
                {attachmentUrl && (
                  <button type="button" onClick={() => setAttachmentUrl('')} style={{ background: 'none', border: 'none', color: 'var(--red)', fontSize: '11.5px', cursor: 'pointer', fontWeight: 700 }}>
                    Xóa ảnh
                  </button>
                )}
              </label>

              {attachmentUrl ? (
                <button
                  type="button"
                  aria-label="Xem lớn ảnh minh chứng đang chọn"
                  onClick={() => setFullAvatarImage({ url: attachmentUrl, title: 'Ảnh minh chứng đang chọn' })}
                  style={{ position: 'relative', display: 'inline-block', marginTop: '4px', padding: 0, border: 0, background: 'transparent', cursor: 'pointer', borderRadius: '10px' }}
                >
                  <img
                    src={attachmentUrl}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    style={{ width: '84px', height: '84px', borderRadius: '10px', objectFit: 'cover', border: '2px solid var(--primary)' }}
                  />
                </button>
              ) : (
                <label style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
                  padding: '14px', borderRadius: '10px', border: '1.5px dashed var(--border)',
                  background: 'var(--bg-raised)', cursor: 'pointer', fontSize: '12.5px', color: 'var(--text-secondary)'
                }}>
                  <Camera size={20} color="var(--primary)" />
                  <span>Chọn ảnh từ thiết bị / Chụp từ camera</span>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleImagePick}
                    style={{ display: 'none' }}
                  />
                </label>
              )}
            </div>

            <div style={{ display: 'flex', gap: '12px' }}>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="btn btn--ghost"
                style={{ flex: 1, padding: '10px', fontSize: '13px', fontWeight: 700 }}
              >
                Hủy bỏ
              </button>
              <button
                type="button"
                onClick={handleCreateRequest}
                disabled={submitting}
                className="btn btn--primary"
                style={{ flex: 2, padding: '10px', fontSize: '13px', fontWeight: 800 }}
              >
                {submitting ? <span className="spinner" /> : '🚀 Gửi đơn xác nhận'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 6. MODAL TỪ CHỐI ĐƠN TỪ */}
      {rejectTarget && (
        <div className="modal-overlay" onClick={() => setRejectTarget(null)}>
          <div className="modal-sheet animate-slide-up" onClick={e => e.stopPropagation()} style={{ maxWidth: '400px', margin: '0 auto' }}>
            <div className="modal-sheet__handle" />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
              <h3 style={{ fontSize: '16px', fontWeight: 800, color: 'var(--red)', margin: 0 }}>Từ chối đơn từ</h3>
              <button onClick={() => setRejectTarget(null)} className="btn btn--ghost" style={{ padding: '4px 8px' }}><X size={18} /></button>
            </div>

            <div className="form-group">
              <label className="form-label" style={{ fontWeight: 700 }}>Lý do từ chối *</label>
              <textarea
                className="form-input"
                rows={3}
                value={rejectNote}
                onChange={e => setRejectNote(e.target.value)}
                placeholder="Nhập ghi chú lý do không duyệt đơn..."
              />
            </div>

            <div style={{ display: 'flex', gap: '8px' }}>
              <button onClick={() => setRejectTarget(null)} className="btn btn--ghost btn--full">Hủy</button>
              <button onClick={handleConfirmReject} disabled={rejecting} className="btn btn--full" style={{ background: 'var(--red)', color: '#fff', border: 'none', fontWeight: 700 }}>
                {rejecting ? <span className="spinner" /> : 'Xác nhận từ chối'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 7. MODAL TỪ CHỐI CA CHẤM CÔNG CẢNH BÁO */}
      {rejectFlaggedTarget && (
        <div className="modal-overlay" onClick={() => setRejectFlaggedTarget(null)}>
          <div className="modal-sheet animate-slide-up" onClick={e => e.stopPropagation()} style={{ maxWidth: '440px', margin: '0 auto' }}>
            <div className="modal-sheet__handle" />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <AlertTriangle size={20} color="var(--red)" />
                <h3 style={{ fontSize: '16px', fontWeight: 800, color: 'var(--red)', margin: 0 }}>Từ chối ca chấm công</h3>
              </div>
              <button onClick={() => setRejectFlaggedTarget(null)} className="btn btn--ghost" style={{ padding: '4px 8px' }} aria-label="Đóng"><X size={18} /></button>
            </div>

            <div style={{ fontSize: '13px', color: 'var(--text-secondary)', marginBottom: '12px', lineHeight: 1.5 }}>
              Xác nhận từ chối ca chấm công của nhân sự <strong>{rejectFlaggedTarget.user_id?.full_name || 'Nhân viên'}</strong> vào ngày <strong>{formatDate(rejectFlaggedTarget.date)}</strong>.
            </div>

            <div style={{ marginBottom: '12px' }}>
              <div style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '6px' }}>
                Gợi ý lý do nhanh:
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {REJECT_REASONS_SUGGESTIONS.map((sug, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setRejectFlaggedReason(sug)}
                    className="chip"
                    style={{ fontSize: '11px', padding: '4px 8px' }}
                  >
                    {sug}
                  </button>
                ))}
              </div>
            </div>

            <div className="form-group">
              <label className="form-label" style={{ fontWeight: 700 }}>Lý do từ chối cụ thể *</label>
              <textarea
                className="form-input"
                rows={3}
                value={rejectFlaggedReason}
                onChange={e => setRejectFlaggedReason(e.target.value)}
                placeholder="Nhập lý do từ chối ca..."
              />
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '16px', cursor: 'pointer', fontSize: '13px' }}>
              <input
                type="checkbox"
                checked={allowRecheckin}
                onChange={e => setAllowRecheckin(e.target.checked)}
              />
              <span>Xóa dữ liệu ca cũ để nhân viên có thể chấm công lại</span>
            </label>

            <div style={{ display: 'flex', gap: '8px' }}>
              <button onClick={() => setRejectFlaggedTarget(null)} className="btn btn--ghost btn--full">Hủy</button>
              <button
                onClick={handleConfirmRejectFlagged}
                disabled={verifyingId === rejectFlaggedTarget._id}
                className="btn btn--full"
                style={{ background: 'var(--red)', color: '#fff', border: 'none', fontWeight: 700 }}
              >
                {verifyingId === rejectFlaggedTarget._id ? <span className="spinner" /> : 'Xác nhận từ chối'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 8. MODAL CHỈNH SỬA QUY ĐỊNH (ADMIN ONLY) */}
      {showEditGuidelinesModal && (
        <div className="modal-overlay" onClick={() => setShowEditGuidelinesModal(false)}>
          <div
            className="modal-sheet animate-slide-up"
            onClick={e => e.stopPropagation()}
            style={{
              maxWidth: '680px', width: '95vw', maxHeight: '90vh',
              overflowY: 'auto', margin: 'auto', borderRadius: '16px', padding: '22px 26px'
            }}
          >
            <div className="modal-sheet__handle" />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid var(--border-muted)', paddingBottom: '12px' }}>
              <h3 style={{ fontSize: '18px', fontWeight: 800, color: 'var(--text)', margin: 0 }}>Cấu Hình Bảng Quy Định Đơn Từ</h3>
              <button onClick={() => setShowEditGuidelinesModal(false)} className="btn btn--ghost" style={{ padding: '6px 10px' }} aria-label="Đóng"><X size={20} /></button>
            </div>

            <div className="form-group" style={{ marginBottom: '14px' }}>
              <label className="form-label" style={{ fontWeight: 700 }}>Chọn loại đơn cần chỉnh sửa</label>
              <select className="form-select" value={editingTypeKey} onChange={e => setEditingTypeKey(e.target.value)}>
                {REQUEST_GROUPS.map(group => {
                  const entries = Object.entries(draftGuidelines).filter(([k]) => (TYPE_CONFIG[k]?.group || 'other') === group.key);
                  if (entries.length === 0) return null;
                  return (
                    <optgroup key={group.key} label={group.label}>
                      {entries.map(([k, v]) => (
                        <option key={k} value={k}>{v.label}</option>
                      ))}
                    </optgroup>
                  );
                })}
              </select>
            </div>

            {draftGuidelines[editingTypeKey] && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '16px' }}>
                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">Mô tả loại đơn</label>
                  <input
                    type="text"
                    className="form-input"
                    value={draftGuidelines[editingTypeKey].desc || ''}
                    onChange={e => setDraftGuidelines({
                      ...draftGuidelines,
                      [editingTypeKey]: { ...draftGuidelines[editingTypeKey], desc: e.target.value }
                    })}
                  />
                </div>
                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">Thời điểm báo cáo quy định</label>
                  <input
                    type="text"
                    className="form-input"
                    value={draftGuidelines[editingTypeKey].timing || ''}
                    onChange={e => setDraftGuidelines({
                      ...draftGuidelines,
                      [editingTypeKey]: { ...draftGuidelines[editingTypeKey], timing: e.target.value }
                    })}
                  />
                </div>
                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">Yêu cầu kèm theo</label>
                  <input
                    type="text"
                    className="form-input"
                    value={draftGuidelines[editingTypeKey].requirement || ''}
                    onChange={e => setDraftGuidelines({
                      ...draftGuidelines,
                      [editingTypeKey]: { ...draftGuidelines[editingTypeKey], requirement: e.target.value }
                    })}
                  />
                </div>
              </div>
            )}

            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button
                type="button"
                onClick={() => setDraftGuidelines(DEFAULT_REQUEST_GUIDELINES)}
                className="btn btn--ghost"
                style={{ fontSize: '12.5px' }}
              >
                Đặt lại mặc định
              </button>
              <button
                type="button"
                onClick={handleSaveGuidelines}
                disabled={savingGuidelines}
                className="btn btn--primary"
                style={{ padding: '8px 18px', fontSize: '13px', fontWeight: 800 }}
              >
                {savingGuidelines ? <span className="spinner" /> : 'Lưu cấu hình 💾'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 9. Lightbox Photo View */}
      {fullAvatarImage && (
        <ImageLightbox
          image={fullAvatarImage}
          onClose={() => setFullAvatarImage(null)}
        />
      )}

      {/* 9.5 Modal Duyệt / Điều Chỉnh / Từ Chối OT Xuyên Ngày (Admin Only) */}
      {otReviewModal && (
        <div className="modal-overlay" onClick={() => setOtReviewModal(null)}>
          <div className="modal-sheet animate-slide-up" style={{ maxWidth: '480px' }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <div style={{ fontSize: '15px', fontWeight: 800, color: 'var(--text)' }}>
                {otReviewModal.mode === 'adjust' ? '✏️ Điều chỉnh & Duyệt số giờ OT' : '❌ Từ chối tính OT ca xuyên ngày'}
              </div>
              <button className="btn btn--ghost" onClick={() => setOtReviewModal(null)} style={{ padding: '4px' }} aria-label="Đóng">
                <X size={18} />
              </button>
            </div>

            <div style={{ marginBottom: '14px', background: 'var(--bg-raised)', padding: '12px', borderRadius: '10px', fontSize: '12.5px' }}>
              <div>Nhân sự: <strong>{otReviewModal.item.user_name}</strong> ({otReviewModal.item.user_code})</div>
              <div style={{ marginTop: '4px' }}>Ca ngày: <strong>{formatDate(otReviewModal.item.date)}</strong> ({formatTime(otReviewModal.item.check_in_time)} ➔ {formatTime(otReviewModal.item.check_out_time)} +1 ngày)</div>
              <div style={{ marginTop: '4px' }}>OT đề xuất: <strong style={{ color: 'var(--yellow)' }}>{otReviewModal.item.ot_hours_proposed} giờ</strong></div>
            </div>

            {otReviewModal.mode === 'adjust' ? (
              <>
                <div className="form-group">
                  <label className="form-label" style={{ fontWeight: 700 }}>Số giờ OT được duyệt (giờ) *</label>
                  <input
                    type="number"
                    step="0.05"
                    min="0"
                    max="24"
                    className="form-input"
                    value={otHoursInput}
                    onChange={e => setOtHoursInput(e.target.value)}
                  />
                </div>
                {Math.abs(parseFloat(otHoursInput || 0) - (otReviewModal.item.ot_hours_proposed || 0)) > 0.05 && (
                  <div className="form-group">
                    <label className="form-label" style={{ fontWeight: 700, color: 'var(--yellow)' }}>
                      Lý do điều chỉnh (Bắt buộc khi đổi số giờ) *
                    </label>
                    <textarea
                      className="form-input"
                      rows={2}
                      placeholder="Nhập lý do tại sao tăng/giảm số giờ OT đề xuất..."
                      value={otAdjustmentReason}
                      onChange={e => setOtAdjustmentReason(e.target.value)}
                    />
                  </div>
                )}
                <div className="form-group">
                  <label className="form-label" style={{ fontWeight: 700 }}>Ghi chú phê duyệt</label>
                  <input
                    type="text"
                    className="form-input"
                    value={otReviewerNote}
                    onChange={e => setOtReviewerNote(e.target.value)}
                  />
                </div>
              </>
            ) : (
              <div className="form-group">
                <label className="form-label" style={{ fontWeight: 700 }}>Lý do từ chối tính OT *</label>
                <textarea
                  className="form-input"
                  rows={3}
                  placeholder="Nhập lý do từ chối tính OT (Ca làm việc vẫn bảo toàn 1.0 công cơ bản)..."
                  value={otReviewerNote}
                  onChange={e => setOtReviewerNote(e.target.value)}
                />
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '16px' }}>
              <button className="btn btn--ghost" onClick={() => setOtReviewModal(null)} disabled={submittingOt}>
                Hủy
              </button>
              <button
                className={`btn ${otReviewModal.mode === 'adjust' ? 'btn--primary' : 'btn--danger'}`}
                onClick={handleSubmitOtReview}
                disabled={submittingOt}
                style={{ fontWeight: 800 }}
              >
                {submittingOt ? 'Đang xử lý...' : otReviewModal.mode === 'adjust' ? 'Xác nhận Duyệt OT' : 'Xác nhận Từ chối'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 10. Confirmation Modal Dialog */}
      {confirm && (
        <ConfirmDialog
          title={confirm.title}
          message={confirm.message}
          confirmLabel={confirm.confirmLabel}
          danger={confirm.danger}
          onConfirm={confirm.onConfirm}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  );
}
