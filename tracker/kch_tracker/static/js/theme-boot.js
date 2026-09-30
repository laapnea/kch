/*
 * theme-boot.js — classic (non-module) script loaded in <head> before the first paint: applies the color
 * scheme the app resolved last time (localStorage 'kch_theme_resolved', written by components/theme.js), so a
 * dark-theme user never sees a white flash while the ES modules load. main.js then keeps it in sync.
 */
(function () {
  try {
    var t = window.localStorage.getItem('kch_theme_resolved');
    if (t === 'light' || t === 'dark') {
      document.documentElement.setAttribute('data-theme', t);
      document.documentElement.style.colorScheme = t;
      var m = document.querySelector('meta[name="theme-color"]');
      if (m) m.setAttribute('content', t === 'dark' ? '#191919' : '#FFFFFF');
    }
  } catch (e) { /* storage blocked: follow the OS until main.js runs */ }
  try {
    // «Настройки → Оформление → Шрифт страниц по умолчанию» (views/settings.js), before the first paint
    var f = window.localStorage.getItem('kch_default_page_font');
    if (f === 'serif' || f === 'mono') document.documentElement.style.setProperty('--page-font', 'var(--font-' + f + ')');
  } catch (e) { /* ignore */ }
}());
