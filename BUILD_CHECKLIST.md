# AutoHive build checklist (every build, every feature)

User, 22 Dec 2026: "whatever feature comes, need the ui and design proper, responsive, so
always make sure that like we done it before".

Before a build is sent:

1. **Design stays AutoHive's own**: same structure, fonts, spacing and components. New
   screens reuse existing classes; colours only through the theme variables (never fixed
   colours), so every theme and dark mode work.
2. **Real screenshots, real content**: run the app with realistic tasks (long titles, long
   bee answers with tables, code and lists, many files, empty states) and screenshot every
   new or changed screen and window.
3. **Five widths**: 1920, 1440, 1280, 1024, 800. Nothing cut off, overlapping, squeezed into
   a column, or scrolling sideways; long paths and names wrap.
4. **Themes**: at least Honey light, Honey dark, Sky light, Sky dark.
5. **Sidebar hidden and shown**, and the narrow icons-only sidebar.
6. **Keyboard**: Tab reaches every control, Esc closes windows, focus is visible.
7. **No errors** in the app's console while clicking through every page.
8. **Tests and typecheck** pass; new behaviour has tests.
9. **Fix everything found**, then screenshot again. Send contact sheets with the build.
