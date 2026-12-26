import { cerrarMeses } from '@/src/screens/personal/utils/arrastreMensual';
import type { FxCache } from '@/src/services/fx';
import type { PersonalEntry, PersonalBudget } from '@/src/types/models';

const budget: PersonalBudget = { currency: 'ARS', monthlyAmount: 1000, includeOwedToMe: false };
const fx: FxCache = { base: 'USD', rates: { USD: 1, ARS: 1000 }, fetchedAt: 1, nextUpdateAt: 0 };
const fecha = (mes: string) => new Date(`${mes}-15T12:00:00`).getTime();
const e = (mes: string, p: Partial<PersonalEntry>): PersonalEntry => ({
  id: `${mes}-${p.amount}`, kind: 'expense', description: 'x', amount: 0, currency: 'ARS',
  category: 'other', date: fecha(mes), createdAt: 1, updatedAt: 1, isDeleted: false, ...p,
} as PersonalEntry);

const entries = [e('2026-10', { amount: 100 }), e('2026-11', { amount: 3000 })];

describe('cerrarMeses (T-313, PLA-6)', () => {
  it('cierra mes por mes acumulando: +900 en noviembre y −1100 en diciembre', () => {
    const r = cerrarMeses({ entries, desde: '2026-10', hasta: '2026-12', budget, fx: null });
    expect(r).toEqual({
      visto: '2026-12', faltan: [],
      arrastres: [
        { cerrado: '2026-10', mes: '2026-11', remaining: 900 },
        { cerrado: '2026-11', mes: '2026-12', remaining: -1100 },
      ],
    });
  });

  it('cada mes sin abrir suma su presupuesto, también a través del año', () => {
    const r = cerrarMeses({ entries: [], desde: '2025-12', hasta: '2026-03', budget, fx: null });
    expect(r.arrastres.map(a => a.remaining)).toEqual([1000, 2000, 3000]);
    expect(r.visto).toBe('2026-03');
  });

  it('sin cotización en un mes del medio se frena ahí, con lo anterior ya cerrado', () => {
    const conUsd = [...entries, e('2026-11', { amount: 1, currency: 'USD' })];
    const r = cerrarMeses({ entries: conUsd, desde: '2026-10', hasta: '2027-01', budget, fx: null });
    expect(r.visto).toBe('2026-11');
    expect(r.arrastres).toEqual([{ cerrado: '2026-10', mes: '2026-11', remaining: 900 }]);
    expect(r.faltan).toEqual(['ARS', 'USD']);

    // Al reintentar, el +900 ya está guardado: se cuenta una sola vez.
    const guardado = [...conUsd, e('2026-11', { kind: 'carryover', isPositiveCarryover: true, amount: 900 })];
    const r2 = cerrarMeses({ entries: guardado, desde: '2026-11', hasta: '2027-01', budget, fx });
    expect(r2.arrastres.map(a => a.remaining)).toEqual([900 + 1000 - 3000 - 1000 * 1, -1100 - 1000 + 1000]);
  });

  it('no reabre un mes que ya tiene su arrastre', () => {
    const cerrado = [...entries, e('2026-11', { kind: 'carryover', isPositiveCarryover: true, amount: 50 })];
    const r = cerrarMeses({ entries: cerrado, desde: '2026-10', hasta: '2026-12', budget, fx: null });
    expect(r.arrastres).toEqual([{ cerrado: '2026-11', mes: '2026-12', remaining: 1000 + 50 - 3000 }]);
  });

  it('si el mes actual ya tiene arrastre (versión anterior) no cierra nada', () => {
    const viejo = [...entries, e('2026-12', { kind: 'carryover', isPositiveCarryover: true, amount: 900 })];
    const r = cerrarMeses({ entries: viejo, desde: '2026-10', hasta: '2026-12', budget, fx: null });
    expect(r).toEqual({ visto: '2026-12', faltan: [], arrastres: [] });
  });

  it('sin presupuesto configurado no arrastra, sólo avanza', () => {
    const r = cerrarMeses({ entries, desde: '2026-10', hasta: '2026-12', budget: { ...budget, monthlyAmount: 0 }, fx: null });
    expect(r).toEqual({ visto: '2026-12', faltan: [], arrastres: [] });
  });
});
