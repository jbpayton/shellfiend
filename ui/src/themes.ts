// The cockpit's themes and its mark. A theme is a set of colour variables in styles.css, chosen per browser.
// The names are the user's: the default is red on black; then the ranks of loot, common to legendary; then a light one.

export interface Theme { key: string; name: string; says: string; accent: string; ground: string; light?: boolean }
export const THEMES: Theme[] = [
  { key: "doomroom", name: "Doomroom", says: "This theme is red on black. It is the default theme.", accent: "#ff2e2e", ground: "#070506" },
  { key: "common", name: "Common", says: "This theme is dark, with white accents.", accent: "#f4f4f2", ground: "#08090a" },
  { key: "magic", name: "Magic", says: "This theme is dark, with green accents.", accent: "#36e06c", ground: "#050806" },
  { key: "rare", name: "Rare", says: "This theme is dark, with blue accents.", accent: "#4d8dff", ground: "#05070b" },
  { key: "epic", name: "Epic", says: "This theme is dark, with purple accents.", accent: "#a866ff", ground: "#07050b" },
  { key: "legendary", name: "Legendary", says: "This theme is dark, with gold accents.", accent: "#f3c24a", ground: "#080705" },
  { key: "high-heavens", name: "High Heavens", says: "This theme is light, with silver.", accent: "#4b5667", ground: "#f6f7f9", light: true },
];
export const DEFAULT_THEME = THEMES[0].key;
export const THEME_KEY = "shellfiend-theme";

/** The sigil, in a 40 by 40 box, stroked with the current colour: the seal's broken ring of three arcs (private data,
    untrusted input, ways out) around a horned head on a spine. Used for the wordmark and the browser tab's icon. */
export const SIGIL_PATHS = [
  ["M23.15 3.80A16.5 16.5 0 0 1 35.60 25.37M32.45 30.82A16.5 16.5 0 0 1 7.55 30.82M4.40 25.37A16.5 16.5 0 0 1 16.85 3.80", 2.4],
  ["M20 31L11.4 16H28.6ZM20 8V31M11.4 16C10.2 13.2 11 10.6 13 9M28.6 16C29.8 13.2 29 10.6 27 9", 1.6],
  ["M17.2 12.2h5.6", 1.5],
] as const;
export const SIGIL_CORE = { cx: 20, cy: 20.6, r: 2.1 };

export function themeKept(): string {
  try { const kept = localStorage.getItem(THEME_KEY); if (kept && THEMES.some((theme) => theme.key === kept)) return kept; } catch { /* the default */ }
  return DEFAULT_THEME;
}

function iconFor(theme: Theme): string {
  const strokes = SIGIL_PATHS.map(([d, width]) => `<path d='${d}' stroke-width='${width}'/>`).join("");
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='-3 -3 46 46'><rect x='-3' y='-3' width='46' height='46' rx='9' fill='${theme.ground}'/>`
    + `<g fill='none' stroke='${theme.accent}' stroke-linecap='round' stroke-linejoin='round'>${strokes}</g><circle cx='${SIGIL_CORE.cx}' cy='${SIGIL_CORE.cy}' r='${SIGIL_CORE.r}' fill='${theme.accent}'/></svg>`;
  return "data:image/svg+xml," + encodeURIComponent(svg);
}

/** Put the theme on the page: the variables, the colour the browser paints its own bars with, and the tab's icon. */
export function applyTheme(key: string): void {
  const theme = THEMES.find((one) => one.key === key) ?? THEMES[0];
  document.documentElement.dataset.theme = theme.key;
  try { localStorage.setItem(THEME_KEY, theme.key); } catch { /* it lasts as long as the page */ }
  document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.setAttribute("href", iconFor(theme));
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute("content", theme.ground);
}

export const isLight = (key: string): boolean => THEMES.find((theme) => theme.key === key)?.light === true;

/**
 * A joke of the user: the cockpit is dark, and a change to the light theme is a flash in the face. Two eyes in black
 * outline show in the middle of the page with the words below them, and fade. They take no click and no focus.
 */
export function showThatTheLightHurts(): void {
  document.querySelector(".ow-my-eyes")?.remove();
  const eye = (x: number) => `<path d='M${x - 34} 40Q${x} 4 ${x + 34} 40Q${x} 76 ${x - 34} 40Z'/><circle cx='${x}' cy='40' r='13'/><circle cx='${x}' cy='40' r='4' fill='currentColor'/>`
    + `<path d='M${x - 30} 16l-7 -9M${x} 6v-6M${x + 30} 16l7 -9' stroke-width='3'/>`;
  const shown = document.createElement("div");
  shown.className = "ow-my-eyes";
  shown.setAttribute("aria-hidden", "true");
  shown.innerHTML = `<svg viewBox='0 -4 200 84' fill='none' stroke='currentColor' stroke-width='4' stroke-linecap='round' stroke-linejoin='round'>${eye(52)}${eye(148)}</svg><div>ow, my eyes</div>`;
  document.body.append(shown);
  shown.addEventListener("animationend", () => shown.remove());
  setTimeout(() => shown.remove(), 4000);
}
