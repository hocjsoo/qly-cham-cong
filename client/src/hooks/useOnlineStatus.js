import { useEffect, useState } from 'react';

function readNavigatorOnline() {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false;
}

/**
 * Tracks browser connectivity via navigator.onLine and online/offline events.
 */
export default function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(readNavigatorOnline);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return isOnline;
}
