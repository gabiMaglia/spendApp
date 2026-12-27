import {
  estadoInicialDeReparto, filasConNuevos, porcentajesDeEdicion, repartirConservando,
} from '@/src/screens/expense/repartoEnEdicion';
import { leerPorcentaje } from '@/src/screens/expense/repartoDeGasto';
import type { Expense, SplitMode } from '@/src/types/models';

const gasto = (splitMode: SplitMode, partes: number[], amount = partes.reduce((a, b) => a + b, 0)): Expense => ({
  splitMode, amount, splits: partes.map((p, i) => ({ userId: ['ua', 'ub', 'uc'][i]!, amount: p, isPaid: false })),
} as Expense);

const montos = (g: Expense, amount: number) => repartirConservando(g, amount).map(s => s.amount);

describe('repartirConservando', () => {
  it('con el mismo monto devuelve las partes guardadas, aunque no sean las que daría el algoritmo', () => {
    expect(montos(gasto('equal', [1, 2]), 3)).toEqual([1, 2]);
  });

  it.each([
    ['equal', [500, 500], 1001, [501, 500]],
    ['percentage', [5095, 5094], 20000, [10000, 10000]],
    ['custom', [1, 2], 10, [4, 6]],
    ['shares', [0, 700, 300], 2000, [0, 1400, 600]],
  ] as const)('monto nuevo en %s', (modo, partes, amount, esperado) => {
    expect(montos(gasto(modo, [...partes]), amount)).toEqual(esperado);
  });

  it.each(['percentage', 'custom', 'shares'] as const)('%s sin partes proporcionables reparte igual', modo => {
    expect(montos(gasto(modo, [0, 0], 0), 100)).toEqual([50, 50]);
  });

  it('suma exacta con montos grandes', () => {
    const total = 999_999_999_999;
    const r = montos(gasto('custom', [333_333_333_333, 1, 7]), total);
    expect(r.reduce((a, b) => a + b, 0)).toBe(total);
  });
});

describe('filas y porcentajes al editar', () => {
  it('los miembros nuevos van al final', () => {
    expect(filasConNuevos(['ub', 'ux'], ['ua', 'ub', 'uc'])).toEqual(['ub', 'ux', 'ua', 'uc']);
  });

  it('con nuevos, los participantes suman 100 exacto y ellos quedan en 0', () => {
    const e = porcentajesDeEdicion(gasto('equal', [334, 333, 333]), ['ua', 'ub', 'uc', 'ud']);
    expect(e.percentSub).toBe('custom');
    expect(e.customPercents.map(leerPorcentaje).reduce((a, b) => a + b, 0)).toBeCloseTo(100, 10);
  });

  it('sin nuevos y todos igual queda «todos igual»', () => {
    expect(porcentajesDeEdicion(gasto('equal', [50, 50]), ['ua', 'ub'])).toMatchObject({ percentSub: 'same', samePercent: '50' });
  });

  it.each(['custom', 'shares', 'equal'] as const)('un gasto %s abre en su modo', modo => {
    expect(estadoInicialDeReparto(gasto(modo, [70, 30]), ['ua', 'ub']).splitMode).toBe(modo);
  });
});
