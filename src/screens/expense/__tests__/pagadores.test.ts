import { camposDePagador, pagadoresIniciales } from '@/src/screens/expense/pagadores';
import type { Expense } from '@/src/types/models';

const payers = [{ userId: 'ua', amount: 500 }, { userId: 'ub', amount: 500 }];
const multi = { amount: 1000, paidById: 'ub', payers } as Expense;

describe('pagadores al editar', () => {
  it('precarga el desglose', () => {
    expect(pagadoresIniciales(multi, 'ux')).toEqual({ multiPayer: true, payerId: 'ub', payers });
  });

  it('sin cambios guarda lo mismo: el principal no se recalcula', () => {
    expect(camposDePagador(multi, pagadoresIniciales(multi, ''), 1000)).toEqual({ paidById: 'ub', payers });
  });

  it('con un desglose nuevo lo normaliza', () => {
    const e = { multiPayer: true, payerId: 'ub', payers: [{ userId: 'ua', amount: 1000 }, { userId: 'ub', amount: 0 }] };
    expect(camposDePagador(multi, e, 1000)).toEqual({ paidById: 'ua', payers: undefined });
  });

  it('un desglose de una sola persona sigue al monto nuevo', () => {
    const uno = { amount: 1000, paidById: 'ua', payers: [{ userId: 'ua', amount: 1000 }] } as Expense;
    expect(camposDePagador(uno, pagadoresIniciales(uno, ''), 1200)).toEqual({ paidById: 'ua', payers: undefined });
  });

  it('en un alta arranca quien carga', () => {
    expect(pagadoresIniciales(undefined, 'ua')).toEqual({ multiPayer: false, payerId: 'ua', payers: [] });
  });
});
