import { resolveSkin } from '@/src/skins/resolveSkin';
import { BRILLO_PRIMARIO } from '@/src/skins/color';

/**
 * T-317: guard de los TOKENS. Todo lo que se escribe o dibuja sobre un color de
 * marca o semántico tiene que leerse en los cuatro casos (skin × esquema),
 * contando el brillo del botón primario en su punto más desfavorable.
 * Texto: 4,5:1 (WCAG AA). Íconos: 3:1.
 */
type Rgb = [number, number, number];

function leer(color: string): [...Rgb, number] {
  const rgba = /rgba\(([^)]+)\)/.exec(color);
  if (rgba) return rgba[1].split(',').map(Number) as [number, number, number, number];
  return [...([1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16)) as Rgb), 1];
}
/** `frente` (con su alfa) compuesto sobre `fondo` opaco. */
function sobre(frente: string, fondo: string | Rgb): Rgb {
  const [r, g, b, a] = leer(frente);
  const base = typeof fondo === 'string' ? (leer(fondo).slice(0, 3) as Rgb) : fondo;
  return [r, g, b].map((v, i) => v * a + base[i] * (1 - a)) as Rgb;
}
function contraste(a: Rgb, b: Rgb): number {
  const lum = (c: Rgb) => {
    const [r, g, bl] = c.map(v => v / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
const ratio = (fg: string, bg: string | Rgb) => {
  const fondo = typeof bg === 'string' ? (leer(bg).slice(0, 3) as Rgb) : bg;
  return contraste(sobre(fg, fondo), fondo);
};

describe.each(['default', 'aero'] as const)('contraste sobre color, skin %s', id => {
  describe.each(['light', 'dark'] as const)('%s', scheme => {
    const { colors: c } = resolveSkin(id, scheme);
    const s = c.semantic;

    it('texto sobre la marca, con y sin el brillo del botón primario', () => {
      const brilloArriba = sobre(`rgba(255,255,255,${BRILLO_PRIMARIO})`, c.brand.primary);
      expect(ratio(c.textOnBrand, c.brand.primary)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(c.textOnBrand, brilloArriba)).toBeGreaterThanOrEqual(4.5);
    });

    it.each(['positive', 'negative', 'neutral', 'warning', 'error'] as const)('texto sobre semantic.%s', k => {
      expect(ratio(c.textOnSemantic, s[k])).toBeGreaterThanOrEqual(4.5);
    });

    it('glifo del sello de Actividad (ícono, 3:1)', () => {
      for (const fondo of [c.brand.primary, c.textTertiary]) {
        expect(ratio(c.textOnBrand, fondo)).toBeGreaterThanOrEqual(3);
      }
    });

    it('texto sobre los fondos suaves', () => {
      for (const base of [c.surface, c.surfaceRaised, c.bg]) {
        const primary = sobre(c.brand.primarySoft, base);
        for (const fg of [c.brand.primary, c.brand.primaryOnSoft, c.text, c.textSecondary]) {
          expect(ratio(fg, primary)).toBeGreaterThanOrEqual(4.5);
        }
        expect(ratio(s.positiveOnSoft, sobre(s.positiveSoft, base))).toBeGreaterThanOrEqual(4.5);
        expect(ratio(s.negativeOnSoft, sobre(s.negativeSoft, base))).toBeGreaterThanOrEqual(4.5);
        expect(ratio(s.warning, sobre(s.warningSoft, base))).toBeGreaterThanOrEqual(4.5);
        expect(ratio(c.textSecondary, sobre(s.warningSoft, base))).toBeGreaterThanOrEqual(4.5);
        expect(ratio(c.text, sobre(s.errorSoft, base))).toBeGreaterThanOrEqual(4.5);
        expect(ratio(s.error, sobre(s.errorSoft, base))).toBeGreaterThanOrEqual(3);
      }
    });
  });
});
