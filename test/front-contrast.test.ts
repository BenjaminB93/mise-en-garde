// Contrastes de public/app/style.css dans les deux thèmes. Texte : 4,5:1 (WCAG AA).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../public/app/style.css', import.meta.url), 'utf8');

/** Variables `--nom: #RRGGBB` du premier bloc `:root {` trouvé à partir de `from`. */
function tokens(from: number): Map<string, string> {
  const start = css.indexOf(':root {', from);
  assert.ok(start >= 0, 'bloc :root introuvable dans style.css');
  const body = css.slice(start, css.indexOf('}', start));
  const out = new Map<string, string>();
  for (const m of body.matchAll(/--([a-z0-9-]+):\s*(#[0-9A-Fa-f]{6})\b/g)) out.set(m[1] as string, (m[2] as string).toUpperCase());
  return out;
}
const dark = tokens(0);
const lightAt = css.indexOf('@media (prefers-color-scheme: light)');
assert.ok(lightAt >= 0, 'thème clair introuvable');
const light = new Map([...dark, ...tokens(lightAt)]);

const channel = (c: number) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const luminance = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * channel(n >> 16) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
};
const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

const SURFACES = ['bg', 'card'];
/** Couleur de texte → fonds sur lesquels elle apparaît. */
const PAIRS: { fg: string; on: string[] }[] = [
  { fg: 'fg', on: [...SURFACES, 'chip', 'accent-bg'] },
  { fg: 'soft', on: [...SURFACES, 'chip'] },
  { fg: 'muted', on: [...SURFACES, 'chip'] },
  { fg: 'faint', on: SURFACES },
  { fg: 'accent', on: [...SURFACES, 'chip', 'accent-bg'] },
  { fg: 'on-accent', on: ['accent-solid'] },
  { fg: 'ok-fg', on: ['ok-bg'] },
  { fg: 'danger', on: SURFACES },
  { fg: 'on-danger', on: ['danger-solid'] },
];

for (const [name, theme] of [['sombre', dark], ['clair', light]] as const) {
  test(`contrastes du thème ${name}`, () => {
    const fails: string[] = [];
    for (const p of PAIRS) {
      for (const bg of p.on) {
        const a = theme.get(p.fg), b = theme.get(bg);
        assert.ok(a && b, `variable --${a ? bg : p.fg} absente du thème ${name}`);
        const r = contrast(a, b);
        if (r < 4.5) fails.push(`--${p.fg} sur --${bg} : ${r.toFixed(2)}`);
      }
    }
    assert.deepEqual(fails, []);
  });
}
