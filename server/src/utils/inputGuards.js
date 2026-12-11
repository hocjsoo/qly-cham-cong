// inputGuards.js — ép kiểu đầu vào từ client trước khi vào query/service.
// BE2-2/SE-9: field vào filter phải là string; object/array -> null để controller trả 400
// thay vì 500 (crash .trim/.toLowerCase) hoặc NoSQL operator injection ({$gt:''}).
const escapeRegex = value => String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const asString = value => (typeof value === 'string' ? value : null);

module.exports = { escapeRegex, asString };
