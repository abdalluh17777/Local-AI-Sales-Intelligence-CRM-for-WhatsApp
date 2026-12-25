// Applies the saved theme before the first paint (no flash). Kept as a static file (not inline) so a strict
// Content-Security-Policy (script-src 'self') can be used. Key and values match src/lib/theme.ts.
(function () {
  var theme = "auto";
  try {
    var saved = window.localStorage.getItem("salesai.theme");
    if (saved === "light" || saved === "dark" || saved === "auto") theme = saved;
  } catch {
    /* storage unavailable: follow the system */
  }
  document.documentElement.setAttribute("data-theme", theme);
})();
