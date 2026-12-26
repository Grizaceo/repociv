// The Civ-style typefaces come from Google Fonts. Asked for after the page is up,
// so a slow or missing connection never holds back the first paint: every
// --font-* variable falls back to a local family.
const FONTS_URL =
  'https://fonts.googleapis.com/css2?family=Cinzel:wght@400;600;700&family=Inter:wght@300;400;500;600;700&family=Outfit:wght@300;400;500;600;700&family=Libre+Baskerville:ital,wght@0,400;0,700;1,400&display=swap';

export function loadWebFonts(): void {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = FONTS_URL;
  document.head.append(link);
}
