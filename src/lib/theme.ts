export type ThemeMode = 'light' | 'dark';

const STORAGE_KEY = 'ks-theme';

export function getInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore storage access issues
  }
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
}

export function applyTheme(mode: ThemeMode): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const isDark = mode === 'dark';
  const changed = root.dataset.theme !== mode || root.classList.contains('dark') !== isDark;

  if (changed) {
    root.setAttribute('data-theme-switching', '');
  }

  root.dataset.theme = mode;
  root.classList.toggle('dark', isDark);

  if (changed) {
    // Force style recalculation while CSS transitions are suppressed so cards & text flip atomically
    void root.offsetHeight;
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          root.removeAttribute('data-theme-switching');
        });
      });
    } else {
      root.removeAttribute('data-theme-switching');
    }
  }

  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
    // Keep same-origin embedded Headlamp theme synchronized with KubeSight
    const prevHeadlampTheme = window.localStorage.getItem('headlampThemePreference');
    if (prevHeadlampTheme !== mode) {
      window.localStorage.setItem('headlampThemePreference', mode);
      window.localStorage.removeItem('cached-current-theme');
    }
  } catch {
    // ignore storage access issues
  }
}
