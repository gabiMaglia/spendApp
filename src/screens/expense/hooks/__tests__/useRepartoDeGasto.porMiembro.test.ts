import { act, renderHook } from '@testing-library/react-native';

import { useRepartoDeGasto } from '@/src/screens/expense/hooks/useRepartoDeGasto';
import type { Expense } from '@/src/types/models';

/** Los % tipeados son de cada persona, no de una posición de la lista. */

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));

const montar = (original: Expense | undefined, miembros: string[]) =>
  renderHook(({ m }: { m: string[] }) => useRepartoDeGasto(original, 10000, m), { initialProps: { m: miembros } });

const partes = (h: ReturnType<typeof montar>) =>
  Object.fromEntries(h.result.current.splits.map(s => [s.userId, s.amount]));

const porPersona = (h: ReturnType<typeof montar>, ...pct: string[]) => {
  act(() => { h.result.current.cambiarModo('percentage'); });
  act(() => { h.result.current.cambiarSubModo('custom'); });
  act(() => { h.result.current.setCustomPercents(pct); });
};

const gasto = {
  id: 'e1', splitMode: 'equal', amount: 10000,
  splits: [{ userId: 'ua', amount: 5000, isPaid: false }, { userId: 'ub', amount: 5000, isPaid: false }],
} as unknown as Expense;

describe('alta', () => {
  it('sale alguien del medio: nadie hereda su %', () => {
    const h = montar(undefined, ['ua', 'ub', 'uc', 'ud']);
    porPersona(h, '40', '30', '10');
    h.rerender({ m: ['ua', 'uc', 'ud'] });
    expect(partes(h)).toEqual({ ua: 4000, uc: 1000, ud: 5000 });
  });

  it('entra alguien: arranca en 0 y los demás conservan lo suyo', () => {
    const h = montar(undefined, ['ua', 'ub']);
    porPersona(h, '70');
    h.rerender({ m: ['ua', 'ub', 'uc'] });
    expect(partes(h)).toEqual({ ua: 7000, ub: 3000, uc: 0 });
    // Y el campo nuevo se puede tipear: el «resto» sigue siendo el mismo.
    act(() => { h.result.current.setCustomPercents(['70', '10']); });
    expect(partes(h)).toEqual({ ua: 7000, uc: 1000, ub: 2000 });
  });
});

describe('quien vuelve al grupo', () => {
  it('arranca en 0, como cualquiera que entra', () => {
    const h = montar(undefined, ['ua', 'ub', 'uc']);
    porPersona(h, '50', '10');
    h.rerender({ m: ['ua', 'uc'] });
    act(() => { h.result.current.setCustomPercents(['50']); });
    h.rerender({ m: ['ua', 'ub', 'uc'] });
    expect(partes(h)).toEqual({ ua: 5000, ub: 0, uc: 5000 });
  });
});

describe('edición', () => {
  it('dos nuevos y sale el primero: el segundo no hereda su %', () => {
    const h = montar(gasto, ['ua', 'ub', 'uc', 'ud', 'ue']);
    porPersona(h, '40', '30', '10', '');
    h.rerender({ m: ['ua', 'ub', 'ud', 'ue'] });
    expect(partes(h)).toEqual({ ua: 4000, ub: 3000, ud: 0, ue: 3000 });
    expect(h.result.current.paraGuardar.map(s => s.userId)).toEqual(['ua', 'ub', 'ue']);
  });

  it('entra alguien con el formulario abierto: el «resto» no cambia de dueño', () => {
    const h = montar(gasto, ['ua', 'ub']);
    porPersona(h, '70');
    h.rerender({ m: ['ua', 'ub', 'uc'] });
    expect(partes(h)).toEqual({ ua: 7000, ub: 3000, uc: 0 });
  });

  it('gasto en porcentaje sin tocar: entra alguien y no cambia nada', () => {
    const h = montar({ ...gasto, splitMode: 'percentage' } as Expense, ['ua', 'ub']);
    h.rerender({ m: ['ua', 'ub', 'uc'] });
    expect(partes(h)).toEqual({ ua: 5000, ub: 5000, uc: 0 });
    expect(h.result.current.splits.map(s => [s.userId, s.percent])).toEqual([['ua', 50], ['uc', 0], ['ub', 50]]);
  });

  it('un reparto con decimales se precarga con coma y se sigue leyendo entero', () => {
    const tercios = {
      ...gasto, splitMode: 'percentage',
      splits: [{ userId: 'ua', amount: 1250, isPaid: false }, { userId: 'ub', amount: 8750, isPaid: false }],
    } as Expense;
    const h = montar(tercios, ['ua', 'ub']);
    // Dos personas: se abre en «Todos igual».
    expect(h.result.current.percentSub).toBe('same');
    expect(h.result.current.samePercent).toBe('12,5');
    expect(h.result.current.customPercents.length ? h.result.current.customPercents : [h.result.current.samePercent])
      .toEqual(['12,5']);
    expect(h.result.current.splits.map(s => s.percent)).toEqual([12.5, 87.5]);
  });
});
