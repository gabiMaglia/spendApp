import { descripcionDeEntrada } from '@/src/screens/personal/utils/descripcionDeEntrada';
import { monthLabel } from '@/src/utils/monthLabel';
import type { PersonalEntry } from '@/src/types/models';

const t = (k: string, o?: { month?: string }) => `${k}:${o?.month}`;
const arrastre = (description: string, mes: string) => ({
  kind: 'carryover', description, date: new Date(`${mes}-01T12:00:00`).getTime(),
} as PersonalEntry);

describe('descripcionDeEntrada (T-313)', () => {
  it('el arrastre se traduce al mostrar, sin tocar el registro', () => {
    const e = arrastre(`Saldo de ${monthLabel('2026-11', 'es')}`, '2026-12');
    expect(descripcionDeEntrada(e, t, 'en')).toBe(`personal.carryover_description:${monthLabel('2026-11', 'en')}`);
    expect(e.description).toBe(`Saldo de ${monthLabel('2026-11', 'es')}`);
  });

  it('uno viejo cerrado tras meses sin abrir conserva SU mes', () => {
    const e = arrastre(`Saldo de ${monthLabel('2026-10', 'es')}`, '2026-12');
    expect(descripcionDeEntrada(e, t, 'pt')).toBe(`personal.carryover_description:${monthLabel('2026-10', 'pt')}`);
  });

  it('un texto que no reconoce se muestra como está', () => {
    expect(descripcionDeEntrada(arrastre('otra cosa', '2026-12'), t, 'en')).toBe('otra cosa');
  });

  it('el resto de las entradas no cambia', () => {
    expect(descripcionDeEntrada({ kind: 'expense', description: 'Pan' } as PersonalEntry, t, 'en')).toBe('Pan');
  });
});
