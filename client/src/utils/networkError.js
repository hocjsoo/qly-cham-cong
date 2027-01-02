// src/utils/networkError.js
// Helpers to classify offline / network errors and format clear Vietnamese messages.

export function isRequestCanceled(err) {
  return err?.name === 'CanceledError' || err?.name === 'AbortError' || err?.code === 'ERR_CANCELED';
}

export function isBrowserOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

export function isOfflineOrNetworkError(err) {
  if (isBrowserOffline()) return true;
  if (!err) return false;
  if (isRequestCanceled(err)) return false;
  return err.isAxiosError === true && !err.response;
}

export function getNetworkErrorMessage(err, fallback = 'Không thể kết nối máy chủ. Vui lòng thử lại.') {
  const apiError = err?.response?.data?.error || err?.response?.data?.message;
  if (apiError) return apiError;
  if (isBrowserOffline()) {
    return 'Bạn đang mất kết nối mạng. Vui lòng kiểm tra Wi-Fi hoặc dữ liệu di động rồi thử lại.';
  }
  if (err?.code === 'ECONNABORTED') {
    return 'Máy chủ phản hồi quá lâu (hết thời gian chờ). Vui lòng thử lại.';
  }
  if (isOfflineOrNetworkError(err)) {
    return 'Mất kết nối tới máy chủ. Vui lòng kiểm tra mạng và thử lại.';
  }
  return fallback;
}
