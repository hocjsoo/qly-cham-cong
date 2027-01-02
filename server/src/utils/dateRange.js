// utils/dateRange.js — Khoảng ngày chuỗi YYYY-MM-DD cho truy vấn $gte/$lt
// Thay thế prefix $regex (^YYYY-MM / ^YYYY-) để MongoDB dùng được index.

const pad2 = n => String(n).padStart(2, '0');

// Khoảng rỗng: không bao giờ khớp bản ghi nào, tương đương ^<giá trị không hợp lệ>-
const EMPTY_RANGE = { $gte: '\uffff', $lt: '\uffff' };

// Cận trên cho năm/tháng cuối cùng (9999): '10000-01-01' KHÔNG lớn hơn '9999-12-31'
// khi so sánh chuỗi ('1' < '9'), nên dùng sentinel cao hơn mọi chuỗi YYYY-MM-DD ASCII.
const MAX_UPPER = '\uffff';

// Chỉ chấp nhận số nguyên dạng chữ số thuần (không '1e1', '0x1', '+1', ' 1 ', '10.0').
const parseStrictInt = (value, pattern) => {
  if (typeof value === 'number') return Number.isInteger(value) ? value : null;
  if (typeof value === 'string' && pattern.test(value)) return Number(value);
  return null;
};

const monthRange = (year, month) => {
  const y = parseStrictInt(year, /^\d{4}$/);
  const m = parseStrictInt(month, /^\d{1,2}$/);
  if (y === null || y < 1000 || y > 9999 || m === null || m < 1 || m > 12) {
    return EMPTY_RANGE;
  }
  if (y === 9999 && m === 12) {
    return { $gte: '9999-12-01', $lt: MAX_UPPER };
  }
  const nextY = m === 12 ? y + 1 : y;
  const nextM = m === 12 ? 1 : m + 1;
  return { $gte: `${y}-${pad2(m)}-01`, $lt: `${nextY}-${pad2(nextM)}-01` };
};

const yearRange = year => {
  const y = parseStrictInt(year, /^\d{4}$/);
  if (y === null || y < 1000 || y > 9999) return EMPTY_RANGE;
  if (y === 9999) return { $gte: '9999-01-01', $lt: MAX_UPPER };
  return { $gte: `${y}-01-01`, $lt: `${y + 1}-01-01` };
};

module.exports = { monthRange, yearRange, EMPTY_RANGE };
