/*
 * The look of the page: Parchment (the default, like a printed page) or Lamplight (for a dim room), chosen in the
 * top bar. The theme itself is shared by all of Duckweed's D&D Tools and lives in aeldara.js (which must load first);
 * this file only gives it the names the rest of Dungeon Drafter uses.
 *
 * The map follows the theme while its colors are a theme's ready-made set (src/palette.js, DM.themeColors), and
 * keeps the colors picked in the Display column otherwise; see app.js.
 */
(function () {
  const DM = (globalThis.DM = globalThis.DM || {});
  const A = globalThis.Aeldara;

  DM.THEMES = A.THEMES;
  DM.DEFAULT_THEME = A.DEFAULT_THEME;
  DM.THEME_KEY = A.THEME_KEY;
  DM.savedTheme = A.savedTheme;
  DM.applyTheme = A.applyTheme;
  DM.saveTheme = A.saveTheme;
  DM.currentTheme = A.currentTheme;
})();
