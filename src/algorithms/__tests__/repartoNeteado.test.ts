import { deudasDelGrupo, type DeudaPar } from '@/src/algorithms/deudasDelGrupo';
import { calculateBalancesByCurrency } from '@/src/algorithms/calculateBalances';
import { idDeGastoNuevo, netaEnElGasto } from '@/src/algorithms/marcaDeReparto';
import { materializeRecurring } from '@/src/services/materializeRecurring';
import { restaurarAlias } from '@/src/store/identityAlias';
import { useAuthStore } from '@/src/store/authStore';
import type { Expense, Payment, RecurringExpense, User } from '@/src/types/models';

/**
 * T-322 (PLA-4): dentro de UN gasto marcado, sólo quien queda debiendo
 * (parte − lo que puso) le debe a quien puso de más. Los gastos sin marca se
 * calculan como siempre: cambiarlos reabriría pares ya saldados.
 */

let n = 0;
function gasto(id: string, pagado: Record<string, number>, partes: Record<string, number>): Expense {
  n++;
  const payers = Object.entries(pagado).map(([userId, amount]) => ({ userId, amount }));
  return {
    id, groupId: 'g', description: 'x', amount: payers.reduce((s, p) => s + p.amount, 0),
    currency: 'ARS', paidById: payers[0]!.userId, payers, splitMode: 'custom', category: 'other',
    date: n, createdAt: n, createdById: payers[0]!.userId, updatedAt: n, isDeleted: false,
    splits: Object.entries(partes).map(([userId, amount]) => ({ userId, amount, isPaid: false })),
  } as Expense;
}
function pago(from: string, to: string, amount: number): Payment {
  n++;
  return {
    id: `p${n}`, groupId: 'g', fromUserId: from, toUserId: to, amount, currency: 'ARS',
    date: n, createdAt: n, createdById: from, updatedAt: n, isDeleted: false,
  } as Payment;
}

const gente = ['a', 'b', 'c', 'd'];
const ver = (d: DeudaPar[]) => d.map(x => `${x.deudor}>${x.acreedor}:${x.monto}`).sort();
const nuevo = () => idDeGastoNuevo(`u${++n}`);
const neto = (e: Expense[], p: Payment[]) => Object.fromEntries(
  calculateBalancesByCurrency(e, p, gente).map(u => [u.userId, u.balances[0]?.amount ?? 0]));
const netoDeDeudas = (d: DeudaPar[]) => Object.fromEntries(gente.map(u => [u,
  d.reduce((s, x) => s + (x.acreedor === u ? x.monto : 0) - (x.deudor === u ? x.monto : 0), 0)]));

describe('marca del gasto', () => {
  it('la llevan los gastos nuevos y las cuotas de una plantilla nacida de uno', () => {
    expect(netaEnElGasto(idDeGastoNuevo('abc'))).toBe(true);
    expect(netaEnElGasto(`rec_de_${idDeGastoNuevo('abc')}_1700000000000`)).toBe(true);
  });

  it.each(['abc', 'rec_abc_1700000000000', 'rec_de_abc_1700000000000', 'tra_g_ARS', 'res_g_ARS', 'de_abc'])(
    '%s sigue con la regla vieja', id => expect(netaEnElGasto(id)).toBe(false));
});

describe('neteo dentro del gasto', () => {
  it('cena de 100, pagada a medias: nadie debe nada', () => {
    const e = gasto(nuevo(), { a: 50, b: 50 }, { a: 50, b: 50 });
    expect(deudasDelGrupo([e], [], gente)).toEqual([]);
  });

  it('el mismo gasto sin marca conserva las deudas cruzadas', () => {
    const e = gasto('viejo', { a: 50, b: 50 }, { a: 50, b: 50 });
    expect(ver(deudasDelGrupo([e], [], gente))).toEqual(['a>b:25', 'b>a:25']);
  });

  it('90 con A 60 y B 30 en tercios: sólo C le debe 30 a A', () => {
    const e = gasto(nuevo(), { a: 60, b: 30 }, { a: 30, b: 30, c: 30 });
    expect(ver(deudasDelGrupo([e], [], gente))).toEqual(['c>a:30']);
  });

  it('un gasto viejo ya saldado no se reabre', () => {
    const e = gasto('viejo', { a: 60, b: 30 }, { a: 30, b: 30, c: 30 });
    const pagos = deudasDelGrupo([e], [], gente).map(d => pago(d.deudor, d.acreedor, d.monto));
    expect(deudasDelGrupo([e], pagos, gente)).toEqual([]);
  });

  it('entre gastos distintos sigue sin compensarse (T-225)', () => {
    const uno = gasto(nuevo(), { a: 100 }, { a: 50, b: 50 });
    const dos = gasto(nuevo(), { b: 40 }, { a: 20, b: 20 });
    expect(ver(deudasDelGrupo([uno, dos], [], gente))).toEqual(['a>b:20', 'b>a:50']);
  });

  it.each([
    [{ a: 100 }, { a: 34, b: 33, c: 33 }],
    [{ a: 100 }, { b: 50, c: 50 }],
    [{ a: 100 }, { a: 100 }],
  ])('con un solo pagador (%j, %j) da lo mismo que antes', (pagado, partes) => {
    expect(deudasDelGrupo([gasto(nuevo(), pagado, partes)], [], gente))
      .toEqual(deudasDelGrupo([gasto('viejo', pagado, partes)], [], gente));
  });

  it('dos deudores y dos acreedores: enteros y márgenes exactos', () => {
    const e = gasto(nuevo(), { a: 50, b: 51 }, { a: 25, b: 25, c: 26, d: 25 });
    const d = deudasDelGrupo([e], [], gente);
    expect(d.every(x => Number.isInteger(x.monto) && x.monto > 0)).toBe(true);
    expect(netoDeDeudas(d)).toEqual({ a: 25, b: 26, c: -26, d: -25 });
    expect(d.every(x => ['c', 'd'].includes(x.deudor) && ['a', 'b'].includes(x.acreedor))).toBe(true);
  });

  it('partes que no suman lo pagado (dato roto): se calcula como antes', () => {
    const partes = { a: 10, b: 10 };
    expect(deudasDelGrupo([gasto(nuevo(), { a: 30, b: 30 }, partes)], [], gente))
      .toEqual(deudasDelGrupo([gasto('viejo', { a: 30, b: 30 }, partes)], [], gente));
  });

  // Un teléfono en 1.0.9 ve «A debe 25 a B»; éste no ve nada.
  it('si la 1.0.9 paga su deuda cruzada, el neto cierra y queda la inversa', () => {
    const e = gasto(nuevo(), { a: 50, b: 50 }, { a: 50, b: 50 });
    const uno = [pago('a', 'b', 25)];
    const d = deudasDelGrupo([e], uno, gente);
    expect(ver(d)).toEqual(['b>a:25']);
    expect(netoDeDeudas(d)).toEqual(neto([e], uno));
    expect(deudasDelGrupo([e], [...uno, pago('b', 'a', 25)], gente)).toEqual([]);
  });
});

// Los pares entre terceros no pueden depender de los alias de cada teléfono.
describe('dos teléfonos: uno sabe que a2 y a son la misma persona', () => {
  afterEach(() => { restaurarAlias([]); useAuthStore.setState({ currentUser: null }); });

  const entrar = (yo: string, alias: string[]) => {
    useAuthStore.setState({ currentUser: { id: yo, name: yo } as User });
    restaurarAlias(alias);
  };
  const deTerceros = (d: DeudaPar[]) => ver(d.filter(x => x.deudor === 'c'));

  it('100: pagan a y b, consumen a2 y c: C debe 25 y 25 en los dos', () => {
    const e = gasto(nuevo(), { a: 50, b: 50 }, { a2: 50, c: 50 });

    entrar('c', []);
    expect(deTerceros(deudasDelGrupo([e], [], ['a', 'b', 'c']))).toEqual(['c>a:25', 'c>b:25']);

    entrar('a', ['a2']);
    const enA = deudasDelGrupo([e], [], ['a', 'a2', 'b', 'c']);
    expect(deTerceros(enA)).toEqual(['c>a:25', 'c>b:25']);
    expect(enA.some(x => x.deudor === x.acreedor)).toBe(false);
    expect(netoDeDeudas(enA)).toEqual({ a: 0, b: 50, c: -50, d: 0 });
  });
});

describe('cuotas recurrentes', () => {
  const plantilla = (id: string): RecurringExpense => ({
    id, groupId: 'g', description: 'Alquiler', amount: 100, currency: 'ARS', paidById: 'a',
    payers: [{ userId: 'a', amount: 50 }, { userId: 'b', amount: 50 }], splitMode: 'equal',
    memberIds: ['a', 'b'], category: 'other', rule: { frequency: 'monthly', startDate: Date.UTC(2026, 0, 10) },
    lastMaterializedAt: null, isActive: true, createdAt: 1, createdById: 'a', updatedAt: 1, isDeleted: false,
  } as RecurringExpense);
  const cuotas = (id: string) => materializeRecurring([plantilla(id)], Date.UTC(2026, 2, 15)).expenses;

  it('heredan la regla por el id de la plantilla', () => {
    const e = cuotas(`de_${idDeGastoNuevo('x')}`);
    expect(e.length).toBeGreaterThan(0);
    expect(deudasDelGrupo(e, [], gente)).toEqual([]);
    expect(deudasDelGrupo(cuotas('de_x'), [], gente)).not.toEqual([]);
  });
});

describe('propiedades (gastos marcados y sin marcar mezclados)', () => {
  // Generador determinístico: el test tiene que ser reproducible.
  let semilla = 11;
  const azar = (max: number) => { semilla = (semilla * 1103515245 + 12345) % 2147483648; return Math.floor(semilla / 65536) % max; };
  const cortar = (total: number, ids: string[]) => {
    let resto = total;
    return Object.fromEntries(ids.map((id, i) => {
      const x = i === ids.length - 1 ? resto : azar(resto + 1);
      resto -= x;
      return [id, x];
    }));
  };
  const algunos = () => { const s = gente.filter(() => azar(3) > 0); return s.length ? s : ['a']; };

  it.each(Array.from({ length: 200 }, (_, i) => i))('escenario %i', () => {
    const gastos = Array.from({ length: 1 + azar(6) }, () => {
      const total = 1 + azar(10_000);
      return gasto(azar(2) ? nuevo() : `v${++n}`, cortar(total, algunos()), cortar(total, algunos()));
    });
    const pagos = Array.from({ length: azar(3) }, () => pago(gente[azar(4)]!, gente[azar(4)]!, 1 + azar(3000)));

    const d = deudasDelGrupo(gastos, pagos, gente);
    expect(d.every(x => Number.isInteger(x.monto) && x.monto > 0)).toBe(true);
    expect(netoDeDeudas(d)).toEqual(neto(gastos, pagos));
    // El orden de llegada de gastos y pagos no cambia el resultado.
    expect(ver(deudasDelGrupo([...gastos].reverse(), [...pagos].reverse(), gente))).toEqual(ver(d));
    // En un gasto marcado nadie es deudor y acreedor a la vez.
    for (const e of gastos.filter(g => netaEnElGasto(g.id))) {
      const uno = deudasDelGrupo([e], [], gente);
      expect(uno.some(x => uno.some(y => y.acreedor === x.deudor))).toBe(false);
    }
  });
});
