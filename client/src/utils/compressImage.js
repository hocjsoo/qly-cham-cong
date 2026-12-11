// Nén ảnh upload từ client (canvas -> JPEG, trần 1MB) dùng chung cho selfie chấm công
// và ảnh đính kèm đơn từ. Thuật toán giữ nguyên từ CheckInPage (FE-10, đợt 2).

const MAX_SOURCE_BYTES = 25 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 1024 * 1024;

const getDataUrlPayloadBytes = value => {
  const payload = String(value || '').split(',', 2)[1] || '';
  return Math.max(0, Math.floor((payload.length * 3) / 4) - ((payload.match(/=*$/)?.[0]?.length) || 0));
};

const readFileAsDataUrl = file => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => typeof reader.result === 'string'
    ? resolve(reader.result)
    : reject(new Error('Không thể đọc dữ liệu ảnh'));
  reader.onerror = () => reject(new Error('Lỗi đọc tệp ảnh'));
  reader.readAsDataURL(file);
});

export const compressImageFile = async file => {
  if (file.size > MAX_SOURCE_BYTES) {
    throw new Error('Ảnh vượt quá 25 MB. Vui lòng chụp lại ở độ phân giải thấp hơn');
  }

  const source = await readFileAsDataUrl(file);
  const image = await new Promise((resolve, reject) => {
    const preview = new Image();
    preview.onload = () => resolve(preview);
    preview.onerror = () => reject(new Error('Định dạng ảnh này chưa được trình duyệt hỗ trợ'));
    preview.src = source;
  });

  if (!image.naturalWidth || !image.naturalHeight) {
    throw new Error('Ảnh không có kích thước hợp lệ');
  }

  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Trình duyệt không thể xử lý ảnh. Vui lòng thử lại');

  const attempts = [
    { maxDimension: 800, quality: 0.82 },
    { maxDimension: 800, quality: 0.68 },
    { maxDimension: 640, quality: 0.72 },
    { maxDimension: 480, quality: 0.68 },
  ];

  for (const { maxDimension, quality } of attempts) {
    const scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const result = canvas.toDataURL('image/jpeg', quality);
    if (getDataUrlPayloadBytes(result) <= MAX_UPLOAD_BYTES) return result;
  }

  throw new Error('Ảnh vẫn quá lớn sau khi tối ưu. Vui lòng chụp lại');
};
