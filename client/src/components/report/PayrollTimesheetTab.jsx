// src/components/report/PayrollTimesheetTab.jsx
// Tab "Chốt công T1–T5" — tổng hợp 05 loại giờ công làm đầu vào tính lương hàng tháng
// Theo Quy chế tiền lương ET-HR-2027 (Đ.5, Đ.6, Đ.12, Đ.13) và phiếu lương của khách.

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { ChevronLeft, ChevronRight, Lock, X, Check, Trash2, AlertTriangle, FileSpreadsheet, Search } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../../services/api';
import { downloadBlob } from '../../utils/downloadBlob';

const MONTHS = ['Tháng 1', 'Tháng 2', 'Tháng 3', 'Tháng 4', 'Tháng 5', 'Tháng 6',
  'Tháng 7', 'Tháng 8', 'Tháng 9', 'Tháng 10', 'Tháng 11', 'Tháng 12'];

const WEEKDAYS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];

// Nhãn ngắn + hệ số theo Quy chế (Đ.13) — dùng cho chú giải và tiêu đề cột
const T_ITEMS = [
  { key: 't1_hours', symbol: 'T1', label: 'Giờ công tiêu chuẩn', factor: '×1', color: '#10b981',
    desc: 'Thực tế trong ca sáng 09:00–12:30 và ca chiều 14:00–18:30; không tính nghỉ trưa' },
  { key: 't2_hours', symbol: 'T2', label: 'OT ngày thường', factor: '×1', color: '#3b82f6',
    desc: 'Khung 19:00–21:00, 02 giờ = 0,25 ngày công; chỉ tính khi QL xác nhận' },
  { key: 't3_hours', symbol: 'T3', label: 'Làm việc Chủ Nhật', factor: '×2', color: '#06b6d4',
    desc: 'Giờ thực tế được QL xác nhận trong ngày Chủ Nhật' },
  { key: 't4_hours', symbol: 'T4', label: 'Làm việc ban đêm', factor: '×2', color: '#8b5cf6',
    desc: 'Khung 22:00–06:00 hôm sau, kể cả ca qua ngày; cần phê duyệt' },
  { key: 't5_hours', symbol: 'T5', label: 'Làm việc ngày lễ, Tết', factor: '×1,5', color: '#ec4899',
    desc: 'Theo Phụ lục 01; giờ thực tế được QL phê duyệt' },
];

// Cột ngày (đơn vị: ngày) — mỗi ngày chỉ tính vào MỘT cột, khớp phiếu lương (C1..C7)
const DAY_COLUMNS = [
  { key: 'ct1_days', label: 'CT1' },
  { key: 'ct2_days', label: 'CT2' },
  { key: 'wfh_days', label: 'WFH (ngày)' },
  { key: 'wfh_credit', label: 'WFH (công)' },
  { key: 'annual_leave_days', label: 'P' },
  { key: 'sick_leave_days', label: 'O' },
  { key: 'special_leave_days', label: 'VR' },
  { key: 'maternity_leave_days', label: 'TS' },
  { key: 'compensatory_leave_days', label: 'NB' },
  { key: 'unpaid_leave_days', label: 'KL' },
  { key: 'holiday_off_days', label: 'Lễ' },
];

const num = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const fmt = (v) => num(v).toFixed(2);

// Giới hạn từng loại giờ (theo Quy chế) — dùng chung cho input và validate phía UI
const HOUR_LIMITS = { t1: 8, t2: 8, t3: 16, t4: 8, t5: 16 };

const nowVn = () => {
  const d = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: 'numeric',
  }).formatToParts(d);
  return {
    month: Number(parts.find(p => p.type === 'month')?.value) || d.getMonth() + 1,
    year: Number(parts.find(p => p.type === 'year')?.value) || d.getFullYear(),
  };
};

function ConfirmDialog({ title, message, confirmLabel = 'Xác nhận', danger = false, busy, onConfirm, onCancel }) {
  return (
    <div className="modal-overlay" style={{ zIndex: 600 }} onClick={onCancel}>
      <div className="modal-sheet animate-slide-up" onClick={e => e.stopPropagation()} style={{ maxWidth: '420px', margin: '0 auto' }}>
        <div className="modal-sheet__handle" />
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
          <div style={{
            width: '36px', height: '36px', borderRadius: '10px',
            background: danger ? 'var(--red-soft)' : 'var(--yellow-soft)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}>
            <AlertTriangle size={20} color={danger ? 'var(--red)' : 'var(--yellow)'} />
          </div>
          <div style={{ fontSize: '16px', fontWeight: 800, color: 'var(--text)' }}>{title}</div>
        </div>
        <div style={{ fontSize: '13px', color: 'var(--text-secondary)', lineHeight: 1.6, marginBottom: '20px' }}>
          {message}
        </div>
        <div style={{ display: 'flex', gap: '10px' }}>
          <button onClick={onCancel} disabled={busy} className="btn btn--ghost btn--full" style={{ padding: '10px', fontWeight: 700 }}>
            Hủy bỏ
          </button>
          <button onClick={onConfirm} disabled={busy} className="btn btn--full"
            style={{ background: danger ? 'var(--red)' : 'var(--primary)', color: '#fff', border: 'none', fontWeight: 800, padding: '10px' }}>
            {busy ? <span className="spinner" /> : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

// Ô nhập giờ: bước 0,25h, kẹp theo giới hạn quy chế
function HourInput({ label, value, max, disabled, onChange }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '10.5px', color: 'var(--text-secondary)' }}>
      {label} <small style={{ opacity: 0.7 }}>(tối đa {max}h)</small>
      <input
        type="number" className="form-input" step="0.25" min="0" max={max}
        value={value ?? ''} disabled={disabled}
        onChange={e => onChange(e.target.value === '' ? null : Number(e.target.value))}
        style={{ padding: '4px 6px', fontSize: '12px', width: '100%' }}
      />
    </label>
  );
}

export default function PayrollTimesheetTab() {
  const vnNow = useMemo(nowVn, []);
  const [month, setMonth] = useState(vnNow.month);
  const [year, setYear] = useState(vnNow.year);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [search, setSearch] = useState('');
  const [editorUserId, setEditorUserId] = useState(null);
  const [confirm, setConfirm] = useState(null); // { type: 'all' | 'user', user_id? }
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [savingDay, setSavingDay] = useState(null); // `${userId}|${date}`
  const requestSeq = useRef(0);
  const controllerRef = useRef(null);

  const load = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const seq = ++requestSeq.current;
    setLoading(true);
    setLoadError(null);
    try {
      const { data: payload } = await api.get(`/payroll-timesheet?month=${month}&year=${year}`, {
        timeout: 30000, signal: controller.signal,
      });
      if (seq !== requestSeq.current || controller.signal.aborted) return;
      setData(payload);
    } catch (err) {
      if (controller.signal.aborted || err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') return;
      if (seq !== requestSeq.current) return;
      setLoadError(err?.response?.data?.error || err?.message || 'Lỗi tải dữ liệu chốt công');
      setData(null);
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [month, year]);

  useEffect(() => {
    load();
    return () => controllerRef.current?.abort();
  }, [load]);

  const shiftMonth = (delta) => {
    setEditorUserId(null);
    if (delta > 0) {
      if (month === 12) { setMonth(1); setYear(y => y + 1); } else setMonth(m => m + 1);
    } else if (month === 1) { setMonth(12); setYear(y => y - 1); } else setMonth(m => m - 1);
  };

  const summary = data?.summary || [];
  const days = data?.days || [];
  const globalLocked = Boolean(data?.global_locked);
  const windows = data?.windows || null;

  // Bộ lọc tìm kiếm rẻ (tối đa ~50 dòng) — tính trực tiếp, không cần memo
  const searchQuery = search.trim().toLowerCase();
  const filteredRows = searchQuery
    ? summary.filter(r => `${r.full_name || ''} ${r.code || ''} ${r.department_name || ''}`.toLowerCase().includes(searchQuery))
    : summary;

  const totals = useMemo(() => {
    const acc = { standard_days: 0, t1_hours: 0, t2_hours: 0, t3_hours: 0, t4_hours: 0, t5_hours: 0, ot_equivalent_hours: 0, paid_days_reference: 0, unconfirmed_days: 0 };
    DAY_COLUMNS.forEach(c => { acc[c.key] = 0; });
    filteredRows.forEach(r => {
      acc.standard_days += num(r.standard_days);
      T_ITEMS.forEach(t => { acc[t.key] += num(r[t.key]); });
      DAY_COLUMNS.forEach(c => { acc[c.key] += num(r[c.key]); });
      acc.ot_equivalent_hours += num(r.ot_equivalent_hours);
      acc.paid_days_reference += num(r.paid_days_reference);
      acc.unconfirmed_days += num(r.unconfirmed_days);
    });
    return acc;
  }, [filteredRows]);

  const daysByUser = new Map();
  days.forEach(d => {
    const key = String(d.user_id);
    if (!daysByUser.has(key)) daysByUser.set(key, []);
    daysByUser.get(key).push(d);
  });

  const handleExport = async () => {
    setExporting(true);
    try {
      const res = await api.get(`/payroll-timesheet/export?month=${month}&year=${year}`, { responseType: 'blob', timeout: 60000 });
      downloadBlob(res.data, `Chot_cong_T1-T5_${String(month).padStart(2, '0')}-${year}.xlsx`);
      toast.success('Đã xuất bảng công T1–T5');
    } catch (err) {
      toast.error(err?.response?.data?.error || 'Lỗi xuất Excel');
    } finally {
      setExporting(false);
    }
  };

  const doConfirm = async () => {
    if (!confirm) return;
    setBusy(true);
    try {
      const body = confirm.type === 'user' ? { month, year, user_id: confirm.user_id } : { month, year };
      await api.post('/payroll-timesheet/confirm-suggestions', body);
      toast.success('Đã xác nhận giờ gợi ý T2–T4');
      setConfirm(null);
      await load();
    } catch (err) {
      toast.error(err?.response?.data?.error || 'Lỗi xác nhận giờ gợi ý');
    } finally {
      setBusy(false);
    }
  };

  const windowsCaption = windows
    ? (windows.from_settings
      ? `Ca sáng ${windows.work_start}–${windows.lunch_start} · Ca chiều ${windows.lunch_end}–${windows.work_end} (theo Cài đặt ca làm việc)`
      : `Ca sáng ${windows.work_start}–${windows.lunch_start} · Ca chiều ${windows.lunch_end}–${windows.work_end} (đang dùng mặc định quy chế)`)
    : 'Đang tải cấu hình ca làm việc…';

  return (
    <div>
      {/* Bảng tổng hợp dạng bảng trên desktop, dạng thẻ trên mobile */}
      <style>{`
        .payroll-ts-mobile { display: none; }
        @media (max-width: 767px) {
          .payroll-ts-desktop { display: none; }
          .payroll-ts-mobile { display: grid; }
        }
      `}</style>

      {/* Toolbar */}
      <div className="card" style={{ padding: '12px 16px', marginBottom: '14px', background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '10px' }}>
          <div>
            <div style={{ fontSize: '16px', fontWeight: 800, color: 'var(--text)' }}>Chốt công tháng — giờ công T1–T5</div>
            <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '2px' }}>
              {windowsCaption} · OT {windows?.ot?.[0] || '19:00'}–{windows?.ot?.[1] || '21:00'} · Đêm {windows?.night?.[0] || '22:00'}–{windows?.night?.[1] || '06:00'}
            </div>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            {globalLocked && (
              <span className="badge badge--danger" style={{ fontSize: '12px', padding: '6px 12px' }}>
                <Lock size={12} /> 🔒 Đã chốt công tháng
              </span>
            )}
            <button className="btn btn--ghost" style={{ padding: '6px 10px', fontSize: '12px' }} onClick={handleExport} disabled={exporting || loading}>
              {exporting ? <span className="spinner" /> : <><FileSpreadsheet size={14} /> Xuất Excel (T1–T5)</>}
            </button>
            <button className="btn btn--primary" style={{ padding: '6px 12px', fontSize: '12px' }} disabled={globalLocked || loading || busy}
              onClick={() => setConfirm({ type: 'all' })}>
              <Check size={14} /> Xác nhận toàn bộ giờ gợi ý T2–T4
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          <div className="timesheet-toolbar__month" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <button onClick={() => shiftMonth(-1)} type="button" aria-label="Tháng trước"><ChevronLeft size={16} /></button>
            <strong style={{ fontSize: '12.5px', minWidth: '92px', textAlign: 'center' }}>{MONTHS[month - 1]} {year}</strong>
            <button onClick={() => shiftMonth(1)} type="button" aria-label="Tháng sau"><ChevronRight size={16} /></button>
          </div>
          <div style={{ position: 'relative', flex: 1, minWidth: '180px' }}>
            <Search size={14} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)', pointerEvents: 'none' }} />
            <input type="text" className="form-input" aria-label="Tìm nhân sự" placeholder="Tìm tên, mã nhân sự…"
              value={search} onChange={e => setSearch(e.target.value)}
              style={{ padding: '6px 10px 6px 30px', fontSize: '12px', width: '100%' }} />
          </div>
          {data && (
            <span className="badge badge--warning" style={{ fontSize: '11.5px' }}>
              {num(data.standard_days)} ngày công chuẩn
            </span>
          )}
        </div>
      </div>

      {/* Legend */}
      <div className="card" style={{ padding: '10px 14px', marginBottom: '14px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '8px' }}>
        {T_ITEMS.map(t => (
          <div key={t.key} style={{ display: 'flex', gap: '6px', fontSize: '11px', lineHeight: 1.45 }}>
            <span style={{ fontWeight: 800, color: t.color, whiteSpace: 'nowrap' }}>{t.symbol} {t.factor}</span>
            <span style={{ color: 'var(--text-secondary)' }}><strong>{t.label}</strong> — {t.desc}</span>
          </div>
        ))}
      </div>

      {loading && (
        <div className="card" style={{ padding: '24px', textAlign: 'center', color: 'var(--text-muted)' }}>
          <span className="spinner" /> Đang tải bảng chốt công…
        </div>
      )}

      {!loading && loadError && (
        <div className="card" style={{ padding: '24px', textAlign: 'center' }}>
          <div style={{ color: 'var(--red)', fontWeight: 700, marginBottom: '8px' }}>Chưa tải được dữ liệu chốt công T1–T5</div>
          <div style={{ fontSize: '12.5px', color: 'var(--text-muted)', marginBottom: '12px' }}>{loadError}</div>
          <button className="btn btn--ghost" onClick={load}>🔄 Thử lại</button>
        </div>
      )}

      {!loading && !loadError && data && (
        <div className="card" style={{ padding: '12px 14px' }}>
          {/* Desktop table */}
          <div className="payroll-ts-desktop" style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11.5px' }}>
              <thead>
                <tr style={{ background: 'var(--bg-raised)', color: 'var(--text-secondary)', fontWeight: 700 }}>
                  <th style={{ padding: '6px', textAlign: 'left' }}>Nhân sự</th>
                  <th style={{ padding: '6px', textAlign: 'right' }} title="Ngày công chuẩn tháng (không gồm Chủ Nhật)">A1</th>
                  <th style={{ padding: '6px', textAlign: 'right', color: '#10b981' }}>T1 (giờ)</th>
                  <th style={{ padding: '6px', textAlign: 'right' }}>T1/8</th>
                  <th style={{ padding: '6px', textAlign: 'right', color: '#3b82f6' }}>T2</th>
                  <th style={{ padding: '6px', textAlign: 'right', color: '#06b6d4' }}>T3</th>
                  <th style={{ padding: '6px', textAlign: 'right', color: '#8b5cf6' }}>T4</th>
                  <th style={{ padding: '6px', textAlign: 'right', color: '#ec4899' }}>T5</th>
                  <th style={{ padding: '6px', textAlign: 'right' }} title="Giờ quy đổi OT = T2 + T3×2 + T4×2 + T5×1,5">Giờ quy đổi OT</th>
                  {DAY_COLUMNS.map(c => (
                    <th key={c.key} style={{ padding: '6px', textAlign: 'right' }}>{c.label}</th>
                  ))}
                  <th style={{ padding: '6px', textAlign: 'right' }}>Tổng công tham chiếu</th>
                  <th style={{ padding: '6px', textAlign: 'center' }}>Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.map(r => (
                  <tr key={String(r.user_id)} onClick={() => setEditorUserId(String(r.user_id))}
                    style={{ cursor: 'pointer', borderBottom: '1px solid var(--border-muted)' }}
                    title="Bấm để xem & xác nhận giờ từng ngày">
                    <td style={{ padding: '6px', textAlign: 'left' }}>
                      <div style={{ fontWeight: 700, color: 'var(--text)' }}>{r.full_name}</div>
                      <div style={{ fontSize: '10px', color: 'var(--text-muted)' }}>{r.code}{r.department_name ? ` · ${r.department_name}` : ''}</div>
                    </td>
                    <td style={{ padding: '6px', textAlign: 'right' }}>{num(r.standard_days)}</td>
                    <td style={{ padding: '6px', textAlign: 'right', fontWeight: 700, color: '#10b981' }}>{fmt(r.t1_hours)}</td>
                    <td style={{ padding: '6px', textAlign: 'right' }}>{fmt(num(r.t1_hours) / 8)}</td>
                    <td style={{ padding: '6px', textAlign: 'right' }}>{fmt(r.t2_hours)}</td>
                    <td style={{ padding: '6px', textAlign: 'right' }}>{fmt(r.t3_hours)}</td>
                    <td style={{ padding: '6px', textAlign: 'right' }}>{fmt(r.t4_hours)}</td>
                    <td style={{ padding: '6px', textAlign: 'right' }}>{fmt(r.t5_hours)}</td>
                    <td style={{ padding: '6px', textAlign: 'right' }}>{fmt(r.ot_equivalent_hours)}</td>
                    {DAY_COLUMNS.map(c => (
                      <td key={c.key} style={{ padding: '6px', textAlign: 'right', color: num(r[c.key]) ? 'var(--text)' : 'var(--text-muted)' }}>{fmt(r[c.key])}</td>
                    ))}
                    <td style={{ padding: '6px', textAlign: 'right', fontWeight: 700 }}>{fmt(r.paid_days_reference)}</td>
                    <td style={{ padding: '6px', textAlign: 'center' }}>
                      {r.is_locked
                        ? <span className="badge badge--danger" style={{ fontSize: '10.5px' }}><Lock size={10} /> Đã chốt</span>
                        : num(r.unconfirmed_days) > 0
                          ? <span className="badge badge--warning" style={{ fontSize: '10.5px' }}>{num(r.unconfirmed_days)} ngày chưa xác nhận</span>
                          : <span className="badge badge--success" style={{ fontSize: '10.5px' }}>Đã xác nhận</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr style={{ background: 'var(--bg-raised)', fontWeight: 800 }}>
                  <td style={{ padding: '6px', textAlign: 'left' }}>TỔNG CỘNG</td>
                  <td style={{ padding: '6px', textAlign: 'right' }}>{num(totals.standard_days)}</td>
                  <td style={{ padding: '6px', textAlign: 'right', color: '#10b981' }}>{fmt(totals.t1_hours)}</td>
                  <td style={{ padding: '6px', textAlign: 'right' }}>{fmt(num(totals.t1_hours) / 8)}</td>
                  <td style={{ padding: '6px', textAlign: 'right' }}>{fmt(totals.t2_hours)}</td>
                  <td style={{ padding: '6px', textAlign: 'right' }}>{fmt(totals.t3_hours)}</td>
                  <td style={{ padding: '6px', textAlign: 'right' }}>{fmt(totals.t4_hours)}</td>
                  <td style={{ padding: '6px', textAlign: 'right' }}>{fmt(totals.t5_hours)}</td>
                  <td style={{ padding: '6px', textAlign: 'right' }}>{fmt(totals.ot_equivalent_hours)}</td>
                  {DAY_COLUMNS.map(c => (
                    <td key={c.key} style={{ padding: '6px', textAlign: 'right' }}>{fmt(totals[c.key])}</td>
                  ))}
                  <td style={{ padding: '6px', textAlign: 'right' }}>{fmt(totals.paid_days_reference)}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>

          {/* Mobile cards */}
          <div className="payroll-ts-mobile" style={{ display: 'grid', gap: '8px' }}>
            {filteredRows.map(r => (
              <button key={String(r.user_id)} onClick={() => setEditorUserId(String(r.user_id))}
                className="card" style={{ padding: '10px 12px', textAlign: 'left', width: '100%' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                  <div>
                    <div style={{ fontWeight: 800, fontSize: '13px' }}>{r.full_name}</div>
                    <div style={{ fontSize: '10.5px', color: 'var(--text-muted)' }}>{r.code}{r.department_name ? ` · ${r.department_name}` : ''}</div>
                  </div>
                  {r.is_locked
                    ? <span className="badge badge--danger" style={{ fontSize: '10px' }}><Lock size={10} /> Đã chốt</span>
                    : num(r.unconfirmed_days) > 0
                      ? <span className="badge badge--warning" style={{ fontSize: '10px' }}>{num(r.unconfirmed_days)}d chưa xác nhận</span>
                      : <span className="badge badge--success" style={{ fontSize: '10px' }}>OK</span>}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '4px', fontSize: '10.5px' }}>
                  {T_ITEMS.map(t => (
                    <div key={t.key} style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: t.color, fontWeight: 700 }}>{t.symbol}</span>
                      <span style={{ fontWeight: 700 }}>{fmt(r[t.key])}</span>
                    </div>
                  ))}
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: 'var(--text-muted)' }}>A1</span><span style={{ fontWeight: 700 }}>{num(r.standard_days)}</span>
                  </div>
                </div>
              </button>
            ))}
          </div>

          {filteredRows.length === 0 && (
            <div style={{ padding: '20px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '12.5px' }}>
              Không có nhân sự khớp bộ lọc.
            </div>
          )}
        </div>
      )}

      {/* Per-user day editor */}
      {editorUserId && !loading && data && (
        <DayEditor
          userId={editorUserId}
          summary={summary.find(r => String(r.user_id) === editorUserId) || null}
          days={daysByUser.get(editorUserId) || []}
          globalLocked={globalLocked}
          savingDay={savingDay}
          setSavingDay={setSavingDay}
          onClose={() => setEditorUserId(null)}
          onReload={load}
          onConfirmUser={() => setConfirm({ type: 'user', user_id: editorUserId })}
        />
      )}

      {confirm && (
        <ConfirmDialog
          title={confirm.type === 'user' ? 'Xác nhận giờ gợi ý T2–T4' : 'Xác nhận toàn bộ giờ gợi ý T2–T4'}
          message={confirm.type === 'user'
            ? 'Các ngày chưa có xác nhận và có giờ gợi ý T2/T3/T4 > 0 sẽ được ghi nhận theo đúng giờ gợi ý. Ngày đã xác nhận giữ nguyên.'
            : `Toàn công ty Tháng ${month}/${year}: các ngày chưa có xác nhận và có giờ gợi ý T2/T3/T4 > 0 sẽ được ghi nhận theo đúng giờ gợi ý.`}
          confirmLabel="Xác nhận"
          busy={busy}
          onConfirm={doConfirm}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  );
}

function DayEditor({ userId, summary, days, globalLocked, savingDay, setSavingDay, onClose, onReload, onConfirmUser }) {
  const locked = globalLocked || Boolean(summary?.is_locked);
  const [draft, setDraft] = useState({}); // key `${date}` -> { t1, t2, t3, t4, t5, wfh_credit, note }
  const [dirty, setDirty] = useState({}); // key -> true

  useEffect(() => {
    const map = {};
    days.forEach(d => {
      const eff = d.effective || {};
      map[d.date] = {
        t1: eff.t1 ?? null, t2: eff.t2 ?? null, t3: eff.t3 ?? null, t4: eff.t4 ?? null, t5: eff.t5 ?? null,
        wfh_credit: eff.wfh_credit ?? null,
        note: d.entry?.note || '',
      };
    });
    setDraft(map);
    setDirty({});
  }, [days]);

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const setField = (date, field, value) => {
    setDraft(prev => ({ ...prev, [date]: { ...prev[date], [field]: value } }));
    setDirty(prev => ({ ...prev, [date]: true }));
  };

  const saveDay = async (date) => {
    const key = `${userId}|${date}`;
    setSavingDay(key);
    const d = draft[date] || {};
    const body = {
      user_id: userId, date,
      t1: d.t1, t2: d.t2, t3: d.t3, t4: d.t4, t5: d.t5,
      wfh_credit: d.wfh_credit ?? undefined,
      note: d.note || undefined,
    };
    try {
      await api.put('/payroll-timesheet/entry', body);
      toast.success(`Đã lưu ${date}`);
      setDirty(prev => ({ ...prev, [date]: false }));
      await onReload();
    } catch (err) {
      toast.error(err?.response?.data?.error || 'Lỗi lưu xác nhận');
    } finally {
      setSavingDay(null);
    }
  };

  const deleteEntry = async (date) => {
    const key = `${userId}|${date}`;
    setSavingDay(key);
    try {
      await api.delete(`/payroll-timesheet/entry/${userId}/${date}`);
      toast.success(`Đã xóa xác nhận ${date}`);
      await onReload();
    } catch (err) {
      toast.error(err?.response?.data?.error || 'Lỗi xóa xác nhận');
    } finally {
      setSavingDay(null);
    }
  };

  const applySuggestion = (date) => {
    const day = days.find(d => d.date === date);
    if (!day) return;
    const s = day.suggested || {};
    setDraft(prev => ({
      ...prev,
      [date]: { ...prev[date], t2: s.t2 ?? 0, t3: s.t3 ?? 0, t4: s.t4 ?? 0 },
    }));
    setDirty(prev => ({ ...prev, [date]: true }));
  };

  const isWfh = (day) => (day.kind === 'wfh') || day.symbol === 'WFH';
  const sorted = useMemo(() => [...days].sort((a, b) => a.date.localeCompare(b.date)), [days]);

  return (
    <div className="modal-overlay" style={{ zIndex: 700 }} onClick={onClose}>
      <div className="modal-sheet animate-slide-up" onClick={e => e.stopPropagation()}
        role="dialog" aria-modal="true" aria-labelledby="payroll-day-editor-title"
        style={{ maxWidth: '860px', margin: '0 auto', maxHeight: '90vh', overflowY: 'auto' }}>
        <div className="modal-sheet__handle" />
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px', marginBottom: '10px' }}>
          <div>
            <div id="payroll-day-editor-title" style={{ fontSize: '16px', fontWeight: 800 }}>
              {summary?.full_name || 'Nhân sự'} — xác nhận giờ từng ngày
            </div>
            <div style={{ fontSize: '11.5px', color: 'var(--text-muted)', marginTop: '2px' }}>
              A1 {num(summary?.standard_days)} ngày · T1 {fmt(summary?.t1_hours)}h · Tổng công tham chiếu {fmt(summary?.paid_days_reference)}
            </div>
          </div>
          <div style={{ display: 'flex', gap: '6px' }}>
            {!locked && (
              <button className="btn btn--ghost" style={{ padding: '5px 10px', fontSize: '12px' }} onClick={onConfirmUser}>
                <Check size={13} /> Xác nhận gợi ý T2–T4
              </button>
            )}
            <button className="btn btn--ghost" style={{ padding: '5px 8px' }} onClick={onClose} aria-label="Đóng">
              <X size={16} />
            </button>
          </div>
        </div>

        {locked && (
          <div className="badge badge--warning" style={{ display: 'block', padding: '8px 10px', marginBottom: '10px', fontSize: '12px' }}>
            🔒 Tháng đã chốt công — không thể chỉnh sửa
          </div>
        )}

        <div style={{ display: 'grid', gap: '6px' }}>
          {sorted.map(day => {
            const isSunday = day.weekday === 0 || day.is_sunday;
            const isHol = Boolean(day.is_holiday);
            const flags = day.flags || [];
            const d = draft[day.date] || {};
            const wfhDay = isWfh(day);
            const busy = savingDay === `${userId}|${day.date}`;
            return (
              <div key={day.date}
                style={{
                  border: '1px solid var(--border)', borderRadius: '10px', padding: '8px 10px',
                  background: isSunday ? 'var(--red-soft)' : isHol ? 'var(--yellow-soft)' : 'var(--bg-card)',
                }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px', marginBottom: '6px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: '12.5px' }}>{day.date.split('-').reverse().join('/')} <small style={{ color: 'var(--text-muted)' }}>{WEEKDAYS[day.weekday] ?? ''}</small></strong>
                    {day.symbol && <span className="badge badge--success" style={{ fontSize: '10px' }}>{day.symbol}</span>}
                    {isHol && <span style={{ fontSize: '10.5px', color: 'var(--yellow)' }}>🎏 {day.holiday_name || 'Ngày lễ'}</span>}
                    {day.check_in && <span style={{ fontSize: '10.5px', color: 'var(--text-muted)' }}>Vào {day.check_in} · Ra {day.check_out || '—'}</span>}
                    {flags.includes('MISSING_PUNCH') && (
                      <span className="badge badge--warning" style={{ fontSize: '10px' }}>Thiếu một lượt chấm công — tạm 0,5 công</span>
                    )}
                    {flags.includes('NO_DATA') && (
                      <span style={{ fontSize: '10px', color: 'var(--text-muted)' }}>Không có dữ liệu chấm công</span>
                    )}
                    {day.entry && <span style={{ fontSize: '10px', color: 'var(--green)' }}>✓ đã xác nhận</span>}
                  </div>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    {dirty[day.date] && !locked && (
                      <button className="btn btn--primary" style={{ padding: '3px 10px', fontSize: '11px' }} disabled={busy} onClick={() => saveDay(day.date)}>
                        {busy ? <span className="spinner" /> : 'Lưu'}
                      </button>
                    )}
                    {day.entry && !locked && (
                      <button className="btn btn--ghost" style={{ padding: '3px 10px', fontSize: '11px', color: 'var(--red)' }} disabled={busy} onClick={() => deleteEntry(day.date)}>
                        <Trash2 size={12} /> Xóa xác nhận
                      </button>
                    )}
                  </div>
                </div>

                {wfhDay ? (
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center', fontSize: '11.5px' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-secondary)' }}>
                      WFH (công)
                      <select className="form-input" style={{ padding: '3px 6px', fontSize: '11.5px', width: 'auto' }}
                        value={d.wfh_credit ?? 0.5} disabled={locked} onChange={e => setField(day.date, 'wfh_credit', Number(e.target.value))}>
                        <option value={0.5}>0.5 — mặc định</option>
                        <option value={1}>1.0 — bất khả kháng</option>
                      </select>
                    </label>
                    <span style={{ color: 'var(--text-muted)' }}>WFH không tính OT/ca đêm</span>
                  </div>
                ) : (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(96px, 1fr))', gap: '6px' }}>
                    <HourInput label="T1" max={HOUR_LIMITS.t1} value={d.t1} disabled={locked} onChange={v => setField(day.date, 't1', v)} />
                    <HourInput label="T2" max={HOUR_LIMITS.t2} value={d.t2} disabled={locked} onChange={v => setField(day.date, 't2', v)} />
                    <HourInput label="T3" max={HOUR_LIMITS.t3} value={d.t3} disabled={locked} onChange={v => setField(day.date, 't3', v)} />
                    <HourInput label="T4" max={HOUR_LIMITS.t4} value={d.t4} disabled={locked} onChange={v => setField(day.date, 't4', v)} />
                    <HourInput label="T5" max={HOUR_LIMITS.t5} value={d.t5} disabled={locked} onChange={v => setField(day.date, 't5', v)} />
                  </div>
                )}

                {!wfhDay && !day.entry && (num(day.suggested?.t2) > 0 || num(day.suggested?.t3) > 0 || num(day.suggested?.t4) > 0) && !locked && (
                  <div style={{ marginTop: '5px', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '10.5px', color: 'var(--yellow)' }}>
                      Gợi ý chưa xác nhận: T2 {fmt(day.suggested?.t2)}h · T3 {fmt(day.suggested?.t3)}h · T4 {fmt(day.suggested?.t4)}h
                    </span>
                    <button className="btn btn--ghost" style={{ padding: '2px 8px', fontSize: '10.5px' }} onClick={() => applySuggestion(day.date)}>
                      Dùng gợi ý
                    </button>
                  </div>
                )}

                {!wfhDay && (
                  <input type="text" className="form-input" aria-label={`Ghi chú ngày ${day.date}`}
                    placeholder="Ghi chú (không bắt buộc, tối đa 500 ký tự)" maxLength={500}
                    value={d.note || ''} disabled={locked} onChange={e => setField(day.date, 'note', e.target.value)}
                    style={{ marginTop: '6px', padding: '4px 8px', fontSize: '11px' }} />
                )}

                {day.entry?.updated_by_name && (
                  <div style={{ marginTop: '3px', fontSize: '10px', color: 'var(--text-muted)' }}>
                    Xác nhận bởi {day.entry.updated_by_name}
                    {day.entry.updated_at ? ` · ${new Date(day.entry.updated_at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}` : ''}
                  </div>
                )}
              </div>
            );
          })}
          {sorted.length === 0 && (
            <div style={{ padding: '16px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '12px' }}>
              Không có ngày công nào trong tháng này.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}