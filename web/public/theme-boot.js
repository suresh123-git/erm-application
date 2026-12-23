// Applies the saved theme before the first paint, so dark-mode users never see a light flash.
// Kept as a file (not inline) so the content security policy needs no 'unsafe-inline'.
(function () {
  try {
    var pref = localStorage.getItem('erm.theme') || 'system';
    var dark = pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  } catch (e) { /* storage blocked: stay light */ }
})();
