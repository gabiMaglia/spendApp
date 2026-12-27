import { partirPorIdentidad, registrarPago } from '@/src/services/registrarPago';
import { useAuthStore } from '@/src/store/authStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupStore } from '@/src/store/groupStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { esYo, restaurarAlias } from '@/src/store/identityAlias';
import { libroDeDeudas } from '@/src/algorithms/libroDeDeudas';
import { deudasDelGrupo } from '@/src/algorithms/deudasDelGrupo';
import { aMedias, grupo, pago } from '@/src/test-utils/dosTelefonos';
import type { Expense, User } from '@/src/types/models';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({ schedulePublish: jest.fn(), deviceId: () => 'dev' }));

const debe = (id: string, quien: string, monto: number, currency = 'ARS'): Expense =>
  aMedias(id, 'g-viejo', monto * 2, 'b', {
    currency: currency as Expense['currency'],
    splits: [{ userId: quien, amount: monto, isPaid: false }, { userId: 'b', amount: monto, isPaid: true }],
  });

function preparar(expenses: Expense[], alias: string[] = ['a'], roster = ['a', 'a2', 'b', 'c']) {
  useAuthStore.setState({ currentUser: { id: 'a2' } as User });
  restaurarAlias(alias);
  useGroupStore.setState({ groups: [grupo({ memberIds: roster })] });
  useExpenseStore.setState({ expenses });
  usePaymentStore.setState({ payments: [] });
}
const resumen = (ps: { fromUserId: string; toUserId: string; amount: number }[]) =>
  ps.map(p => `${p.fromUserId}>${p.toUserId} ${p.amount}`);
const dos = () => [debe('e1', 'a', 500), debe('e2', 'a2', 300)];

it('pago de más: la suma es la tipeada y nadie queda en cero ni negativo', () => {
  preparar(dos());
  const partes = partirPorIdentidad(pago('p', 'g-viejo', 'a2', 'b', 1000));
  expect(resumen(partes)).toEqual(['a2>b 500', 'a>b 500']);
  expect(new Set(partes.map(p => p.id)).size).toBe(2);
  expect(partes[0]!.id).toBe('p');
});

it('pago de más con una sola identidad que debe: un solo pago, a su nombre', () => {
  preparar([debe('e1', 'a', 500)]);
  expect(resumen(partirPorIdentidad(pago('p', 'g-viejo', 'a2', 'b', 700)))).toEqual(['a>b 700']);
});

it('un pago que no llega a la segunda identidad no crea una parte en cero', () => {
  preparar(dos());
  expect(resumen(partirPorIdentidad(pago('p', 'g-viejo', 'a2', 'b', 300)))).toEqual(['a2>b 300']);
});

it.each(['CLP', 'PYG'])('%s: enteros que suman exacto', currency => {
  preparar([debe('e1', 'a', 3333, currency), debe('e2', 'a2', 1667, currency)]);
  const partes = partirPorIdentidad({ ...pago('p', 'g-viejo', 'a2', 'b', 4001), currency: currency as 'ARS' });
  expect(partes.map(p => p.amount)).toEqual([1667, 2334]);
  expect(partes.every(p => Number.isInteger(p.amount) && p.currency === currency)).toBe(true);
});

it('la deuda de otra moneda no cuenta', () => {
  preparar([debe('e1', 'a', 500, 'USD'), debe('e2', 'a2', 300)]);
  expect(resumen(partirPorIdentidad(pago('p', 'g-viejo', 'a2', 'b', 800)))).toEqual(['a2>b 800']);
});

it.each([
  ['sin alias', [], ['a', 'a2', 'b', 'c']],
  ['con una sola identidad mía en el grupo', ['a'], ['a2', 'b', 'c']],
])('%s el registro queda idéntico', (_n, alias, roster) => {
  preparar(dos(), alias as string[], roster as string[]);
  const entrada = pago('p', 'g-viejo', 'a2', 'b', 800);
  registrarPago(entrada);
  const conPuerta = usePaymentStore.getState().payments;
  usePaymentStore.setState({ payments: [] });
  usePaymentStore.getState().addPayment(entrada);
  // La firma lleva `rev`, que es la hora: se compara todo lo demás.
  const sinFirma = ({ rev: _r, s: _s, ...resto }: Record<string, unknown>) => resto;
  expect(conPuerta.map(p => sinFirma(p as never))).toEqual(usePaymentStore.getState().payments.map(p => sinFirma(p as never)));
  expect(sinFirma(conPuerta[0] as never)).toEqual(sinFirma({ ...entrada, k: conPuerta[0]!.k }));
});

it('entre dos que no soy yo no se toca, aunque parezcan la misma persona', () => {
  preparar([aMedias('e1', 'g-viejo', 1000, 'b', {
    splits: [{ userId: 'c', amount: 500, isPaid: false }, { userId: 'c2', amount: 500, isPaid: false }],
  })], ['a'], ['a', 'a2', 'b', 'c', 'c2']);
  const entrada = pago('p', 'g-viejo', 'c', 'b', 1000);
  expect(partirPorIdentidad(entrada)).toEqual([entrada]);
});

it('los pagos partidos se guardan en una sola escritura', () => {
  preparar(dos());
  const cambios: number[] = [];
  const soltar = usePaymentStore.subscribe(s => cambios.push(s.payments.length));
  registrarPago(pago('p', 'g-viejo', 'a2', 'b', 800));
  soltar();
  expect(cambios).toEqual([2]);
});

it('en un grupo traspasado el residuo se calcula sin alias', () => {
  const viejo = grupo({ id: 'g0', memberIds: ['a', 'a2', 'b'], supersededByGroupId: 'g-viejo' });
  preparar([]);
  const nuevo = useGroupStore.getState().groups[0]!;
  const libro = libroDeDeudas(nuevo, {
    groups: [viejo, nuevo], expenses: [aMedias('v1', 'g0', 1000, 'b', {
      splits: [{ userId: 'a', amount: 500, isPaid: false }, { userId: 'b', amount: 500, isPaid: true }],
    })], payments: [],
  });
  expect(libro.expenses.flatMap(e => e.splits.map(s => s.userId))).toEqual(['a']);
});

describe('grupo traspasado con dos identidades mías (T-355)', () => {
  const viejo = grupo({ id: 'g0', memberIds: ['a', 'a2', 'b', 'c'], supersededByGroupId: 'g-viejo' });
  // Saldo arrastrado: a +10000, a2 −6000, b +4000, c −8000.
  const gastoViejo = aMedias('v1', 'g0', 14000, 'a', {
    payers: [{ userId: 'a', amount: 10000 }, { userId: 'b', amount: 4000 }],
    splits: [{ userId: 'a2', amount: 6000, isPaid: false }, { userId: 'c', amount: 8000, isPaid: false }],
  });
  const montar = () => {
    preparar([]);
    useGroupStore.setState({ groups: [viejo, ...useGroupStore.getState().groups] });
    useExpenseStore.setState({ expenses: [gastoViejo] });
  };
  /** Los pares como los ve quien tiene esos alias (ninguno: otro teléfono). */
  const pares = (alias: string[]) => {
    restaurarAlias(alias);
    const { groups } = useGroupStore.getState();
    const { expenses } = useExpenseStore.getState();
    const nuevo = groups.find(g => g.id === 'g-viejo')!;
    const libro = libroDeDeudas(nuevo, { groups, expenses, payments: usePaymentStore.getState().payments });
    return deudasDelGrupo(libro.expenses, libro.payments, nuevo.memberIds);
  };

  it('saldar lo que yo veo deja saldado lo mío en el teléfono del otro', () => {
    montar();
    const mias = pares(['a']).filter(d => esYo(d.deudor) || esYo(d.acreedor));
    expect(mias.length).toBeGreaterThan(0);
    for (const d of mias) {
      registrarPago(pago(`p-${d.deudor}-${d.acreedor}`, 'g-viejo', d.deudor, d.acreedor, d.monto));
    }
    expect(pares(['a'])).toEqual(pares(['a']).filter(d => !esYo(d.deudor) && !esYo(d.acreedor)));
    const delOtro = pares([]).filter(d => [d.deudor, d.acreedor].some(id => id === 'a' || id === 'a2'))
      // Entre mis dos identidades no hay nada que pagar.
      .filter(d => ![d.deudor, d.acreedor].every(id => id === 'a' || id === 'a2'))
      .filter(d => [d.deudor, d.acreedor].includes('b'));
    expect(delOtro).toEqual([]);
  });
});
