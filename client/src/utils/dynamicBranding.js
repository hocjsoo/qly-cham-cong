// src/utils/dynamicBranding.js
// Cập nhật động toàn bộ Favicon, Apple Touch Icon (iOS) và Web App Manifest (Android/PWA)
// khi Admin thay đổi Logo hoặc Tên công ty trong Cài đặt hệ thống.

let currentManifestBlobUrl = null;

export const DEFAULT_COMPANY_NAME = 'Kiến trúc ET';
export const DEFAULT_COMPANY_LOGO_URL = '/logo.png';
export const DEFAULT_COMPANY_ADDRESS = '7 P. Nguyễn Thị Định, Trung Hoà, Cầu Giấy, Hà Nội';
export const DEFAULT_EMAIL_FOOTER_NOTE = 'Thư được gửi tự động từ hệ thống ET Office Portal.';

const LEGACY_COMPANY_NAMES = new Set([
  'ET Architects',
  'Công ty Cổ phần Kiến trúc ET',
]);

export function normalizeCompanyName(companyName) {
  const resolvedName = typeof companyName === 'string' ? companyName.trim() : '';
  if (!resolvedName || LEGACY_COMPANY_NAMES.has(resolvedName)) return DEFAULT_COMPANY_NAME;
  return resolvedName;
}

export function applyDynamicBranding(companyName, logoUrl) {
  if (typeof document === 'undefined') return;

  const resolvedName = normalizeCompanyName(companyName);
  const hasCustomLogo = Boolean(logoUrl && logoUrl !== DEFAULT_COMPANY_LOGO_URL);
  const resolvedLogoUrl = hasCustomLogo ? logoUrl : '/pwa-192x192.png';

  // 1. Cập nhật document.title
  document.title = `${resolvedName} — Chấm Công Thông Minh`;

  let themeColorMeta = document.querySelector("meta[name='theme-color']");
  if (!themeColorMeta) {
    themeColorMeta = document.createElement('meta');
    themeColorMeta.name = 'theme-color';
    document.head.appendChild(themeColorMeta);
  }
  themeColorMeta.content = '#17191b';

  // 2. Cập nhật Favicon (tất cả các thẻ link rel="icon" và "shortcut icon")
  document.querySelectorAll("link[rel='icon'], link[rel='shortcut icon']").forEach((link) => {
    if (!hasCustomLogo && link.sizes?.value === '512x512') {
      link.href = '/pwa-512x512.png';
    } else {
      link.href = resolvedLogoUrl;
    }
  });
  if (!document.querySelector("link[rel='icon']")) {
    const link = document.createElement('link');
    link.rel = 'icon';
    link.href = resolvedLogoUrl;
    document.head.appendChild(link);
  }
  if (!document.querySelector("link[rel='shortcut icon']")) {
    const link = document.createElement('link');
    link.rel = 'shortcut icon';
    link.href = resolvedLogoUrl;
    document.head.appendChild(link);
  }

  // 3. Cập nhật Apple Touch Icon (Dành cho iOS Safari khi Add to Home Screen)
  let appleTouchLink = document.querySelector("link[rel='apple-touch-icon']");
  if (!appleTouchLink) {
    appleTouchLink = document.createElement('link');
    appleTouchLink.rel = 'apple-touch-icon';
    document.head.appendChild(appleTouchLink);
  }
  appleTouchLink.href = hasCustomLogo ? logoUrl : '/apple-touch-icon.png';

  // 4. Cập nhật Dynamic Web App Manifest (Dành cho Android Chrome PWA)
  try {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const toAbsoluteUrl = (path) => {
      if (!origin || /^https?:\/\//i.test(path) || path.startsWith('data:')) return path;
      return `${origin}${path.startsWith('/') ? '' : '/'}${path}`;
    };

    const manifestObj = {
      id: '/',
      short_name: resolvedName,
      name: `${resolvedName} — Chấm Công Thông Minh`,
      description: `Hệ thống quản lý chấm công và nhân sự thông minh ${resolvedName}`,
      icons: [
        { src: toAbsoluteUrl('/pwa-192x192.png'), sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: toAbsoluteUrl('/pwa-512x512.png'), sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: toAbsoluteUrl('/pwa-maskable-192x192.png'), sizes: '192x192', type: 'image/png', purpose: 'maskable' },
        { src: toAbsoluteUrl('/pwa-maskable-512x512.png'), sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
      start_url: toAbsoluteUrl('/checkin'),
      scope: toAbsoluteUrl('/'),
      background_color: '#101214',
      theme_color: '#17191b',
      display: 'standalone',
      orientation: 'portrait',
    };

    // Nếu dùng tên mặc định và logo mặc định thì giữ nguyên static /manifest.json để PWA install ổn định hơn
    let manifestLink = document.querySelector("link[rel='manifest']");
    if (!manifestLink) {
      manifestLink = document.createElement('link');
      manifestLink.rel = 'manifest';
      document.head.appendChild(manifestLink);
    }

    if (!hasCustomLogo && resolvedName === DEFAULT_COMPANY_NAME) {
      if (currentManifestBlobUrl) {
        URL.revokeObjectURL(currentManifestBlobUrl);
        currentManifestBlobUrl = null;
      }
      manifestLink.href = '/manifest.json';
      return;
    }

    if (currentManifestBlobUrl) {
      URL.revokeObjectURL(currentManifestBlobUrl);
    }

    const manifestBlob = new Blob([JSON.stringify(manifestObj)], { type: 'application/json' });
    currentManifestBlobUrl = URL.createObjectURL(manifestBlob);
    manifestLink.href = currentManifestBlobUrl;
  } catch (e) {
    console.warn('Could not generate dynamic web manifest:', e);
  }
}
