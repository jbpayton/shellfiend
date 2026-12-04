# Make the header picture of the README (python3 how_the_header_is_made.py ui/node_modules/@fontsource out.svg): the sigil (it moves), the name in the display font of the cockpit, and a
# shell line. The letters are turned into shapes, so the picture needs no font where it is shown.
import sys
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

FONTS = sys.argv[1]; OUT = sys.argv[2]
GROUND, TEXT, FAINT, LINE, ACCENT, HOT = "#070506", "#e6dedd", "#6a5b5d", "#271b1d", "#ff2e2e", "#ff5a4f"

def shapes(file, text, size, x, y, spacing=0.0):
    """The text as one path that starts at x on the baseline y. Gives the path and the x where the text ends."""
    font = TTFont(f"{FONTS}/{file}"); glyphs = font.getGlyphSet(); cmap = font.getBestCmap(); scale = size / font["head"].unitsPerEm
    parts = []
    for letter in text:
        name = cmap[ord(letter)]; pen = SVGPathPen(glyphs)
        glyphs[name].draw(TransformPen(pen, (scale, 0, 0, -scale, x, y)))
        parts.append(pen.getCommands()); x += glyphs[name].width * scale + spacing * size
    return "".join(parts), x - spacing * size

W, H = 1280, 360
SIGIL = 190; sx = 130; sy = (H - SIGIL) / 2 - 14; k = SIGIL / 40
name, name_end = shapes("barlow-condensed/files/barlow-condensed-latin-700-normal.woff", "SHELLFIEND", 156, sx + SIGIL + 40, 192, 0.09)
sub, _ = shapes("barlow-condensed/files/barlow-condensed-latin-600-normal.woff", "DOOMROOM OVERDRIVE", 30, sx + SIGIL + 44, 244, 0.24)
label, label_end = shapes("barlow-condensed/files/barlow-condensed-latin-600-normal.woff", "THE DEMIURGE", 15, 62, 39, 0.16)
line_text = "$ unleash the agents. hold the gates."
shell, shell_end = shapes("ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff", line_text, 21, sx + SIGIL + 46, 296)
shell_start = sx + SIGIL + 46; step = (shell_end - shell_start) / len(line_text)

# The floor: lines that run to one point, and lines across that come nearer.
vx, vy = W / 2, 200
rays = "".join(f"M{vx + (x - vx) * 0.12:.1f} {vy + (H - vy) * 0.12 + 62:.1f}L{x} {H}" for x in range(-1400, W + 1401, 140))
across = "".join(
    f'<path d="M0 0H{W}" stroke="{ACCENT}" stroke-width="1"><animateTransform attributeName="transform" type="translate" values="0 281;0 {H + 4}" dur="6s" begin="-{n}s" repeatCount="indefinite" calcMode="spline" keyTimes="0;1" keySplines="0.6 0 1 0.6"/>'
    f'<animate attributeName="opacity" values="0;0.5" dur="6s" begin="-{n}s" repeatCount="indefinite"/></path>' for n in range(6))

svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" role="img" aria-label="Shellfiend: Doomroom Overdrive">
<defs>
  <filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="7" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  <radialGradient id="heat" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="{ACCENT}" stop-opacity="0.20"/><stop offset="1" stop-color="{ACCENT}" stop-opacity="0"/></radialGradient>
  <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{GROUND}" stop-opacity="1"/><stop offset="1" stop-color="{GROUND}" stop-opacity="0"/></linearGradient>
  <clipPath id="typed"><rect x="{shell_start - 2:.1f}" y="270" height="36" width="0"><animate attributeName="width" dur="9s" repeatCount="indefinite" calcMode="discrete"
    keyTimes="{";".join(f"{0.08 + 0.3 * n / len(line_text):.4f}" if n else "0" for n in range(len(line_text) + 1))}" values="{";".join(f"{step * n + 2:.1f}" for n in range(len(line_text) + 1))}"/></rect></clipPath>
</defs>
<rect width="{W}" height="{H}" fill="{GROUND}"/>
<g opacity="0.55"><path d="{rays}" stroke="{ACCENT}" stroke-width="1" opacity="0.22" fill="none"/>{across}</g>
<rect y="262" width="{W}" height="60" fill="url(#fade)"/>
<ellipse cx="{sx + SIGIL / 2}" cy="{sy + SIGIL / 2}" rx="230" ry="190" fill="url(#heat)"><animate attributeName="opacity" values="0.7;1;0.7" dur="4s" repeatCount="indefinite"/></ellipse>
<rect x="40.5" y="33.5" width="{W - 81}" height="{H - 67}" fill="none" stroke="{ACCENT}" stroke-opacity="0.55"/>
<rect x="54" y="26" width="{label_end - 62 + 16:.1f}" height="16" fill="{GROUND}"/><path d="{label}" fill="{ACCENT}"/>
<g transform="translate({sx} {sy}) scale({k})" fill="none" stroke="{ACCENT}" stroke-linecap="round" stroke-linejoin="round" filter="url(#glow)">
  <circle cx="20" cy="20" r="19.3" stroke-width="0.35" stroke-dasharray="0.6 2.2" opacity="0.7"><animateTransform attributeName="transform" type="rotate" from="360 20 20" to="0 20 20" dur="40s" repeatCount="indefinite"/></circle>
  <path d="M23.15 3.80A16.5 16.5 0 0 1 35.60 25.37M32.45 30.82A16.5 16.5 0 0 1 7.55 30.82M4.40 25.37A16.5 16.5 0 0 1 16.85 3.80" stroke-width="2.4"><animateTransform attributeName="transform" type="rotate" from="0 20 20" to="360 20 20" dur="14s" repeatCount="indefinite"/></path>
  <path d="M20 31L11.4 16H28.6ZM20 8V31M11.4 16C10.2 13.2 11 10.6 13 9M28.6 16C29.8 13.2 29 10.6 27 9" stroke-width="1.6"/>
  <path d="M17.2 12.2h5.6" stroke-width="1.5"/>
  <circle cx="20" cy="20.6" r="2.1" fill="{HOT}" stroke="none"><animate attributeName="r" values="1.8;2.7;1.8" dur="2s" repeatCount="indefinite"/><animate attributeName="opacity" values="0.75;1;0.75" dur="2s" repeatCount="indefinite"/></circle>
</g>
<path d="{name}" fill="{TEXT}"/>
<path d="{sub}" fill="{ACCENT}"/>
<g clip-path="url(#typed)"><path d="{shell}" fill="#9d8f90"/></g>
<rect y="277" width="11" height="24" fill="{ACCENT}"><animate attributeName="x" dur="9s" repeatCount="indefinite" calcMode="discrete"
  keyTimes="{";".join(f"{0.08 + 0.3 * n / len(line_text):.4f}" if n else "0" for n in range(len(line_text) + 1))}" values="{";".join(f"{shell_start + step * n + 3:.1f}" for n in range(len(line_text) + 1))}"/>
  <animate attributeName="opacity" values="1;1;0;0" keyTimes="0;0.5;0.5;1" dur="1s" repeatCount="indefinite"/></rect>
</svg>'''
open(OUT, "w").write(svg); print(len(svg), "bytes; the name ends at", round(name_end))
