(function () {
  try {
    var saved = localStorage.getItem('ks-theme');
    var theme = saved === 'light' || saved === 'dark' ? saved : 'light';
    var root = document.documentElement;
    root.dataset.theme = theme;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  } catch {
    // ignore storage errors
  }
})();
