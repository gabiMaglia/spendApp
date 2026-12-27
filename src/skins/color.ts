import { Colors } from '@/src/constants/colors';

function canales(color: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return null;
  const hex = m[1].length === 3 ? m[1].split('').map(ch => ch + ch).join('') : m[1];
  const n = parseInt(hex, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function luminancia(color: string): number {
  const [r, g, b] = (canales(color) ?? [0, 0, 0]).map(v => v / 255)
    .map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Ratio de contraste WCAG (1 a 21) entre dos colores hex opacos. */
export function contraste(a: string, b: string): number {
  const [x, y] = [luminancia(a), luminancia(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

// En orden de preferencia. El negro puro sólo entra donde el texto oscuro de
// los tokens no llega (el rojo de la paleta de avatares: 4,04 contra 4,72).
const TINTAS = [Colors.light.textOnBrand, Colors.light.textOnAccent, '#000000'] as const;

/**
 * Color para escribir o dibujar sobre un fondo de paleta (avatar, categoría).
 * `minimo`: 4.5 para texto, 3 para glifos e íconos.
 */
export function tintaSobre(fondo: string, minimo: 3 | 4.5): string {
  return TINTAS.find(t => contraste(t, fondo) >= minimo) ?? '#000000';
}

/** Opacidad del fondo del cubo de categoría sin elegir, y del relleno del dibujo. */
export const ALFA_CUBO = 0.14;
export const ALFA_RELLENO = 0.3;

/** `frente` con opacidad `alfa` sobre `fondo` opaco. */
function mezcla(frente: string, fondo: string, alfa: number): string {
  const [f, b] = [canales(frente), canales(fondo)];
  if (!f || !b) return fondo;
  return `#${f.map((v, i) => Math.round(v * alfa + b[i] * (1 - alfa)).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Trazo de una categoría sin elegir (T-339): su color, oscurecido lo justo para
 * llegar a 3:1 sobre el relleno suave del dibujo, que es lo más oscuro que
 * cruza. Se bajan los tres canales por igual, así el tono se sigue reconociendo.
 * Sólo con fondo claro. `superficie`: la más oscura sobre la que puede ir.
 */
export function trazoSobreSuave(tinte: string, superficie: string): string {
  const rgb = canales(tinte);
  if (!rgb) return tinte;
  const fondo = mezcla(tinte, mezcla(tinte, superficie, ALFA_CUBO), ALFA_RELLENO);
  if (luminancia(fondo) < 0.18) return tinte;
  for (let factor = 1; factor > 0; factor -= 0.02) {
    const trazo = `#${rgb.map(v => Math.round(v * factor).toString(16).padStart(2, '0')).join('')}`;
    if (contraste(trazo, fondo) >= 3) return factor === 1 ? tinte : trazo;
  }
  return '#000000';
}

/** `#RGB`/`#RRGGBB` → `rgba(r,g,b,alfa)`. Cualquier otra cosa vuelve tal cual. */
export function conAlfa(color: string, alfa: number): string {
  const rgb = canales(color);
  return rgb ? `rgba(${rgb.join(',')},${alfa})` : color;
}

/**
 * Blanco que el botón primario de Aero suma en su borde de arriba (T-292). Lo
 * lee el guard de contraste: es el punto más claro sobre el que se escribe.
 */
export const BRILLO_PRIMARIO = 0.16;
