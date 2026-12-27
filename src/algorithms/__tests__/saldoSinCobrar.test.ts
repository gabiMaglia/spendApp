import { dejaSinExplicar } from '@/src/algorithms/saldoSinCobrar';
import { restaurarAlias } from '@/src/store/identityAlias';
import { useAuthStore } from '@/src/store/authStore';
import { gasto, grupo, pago } from '@/src/test-utils/dosTelefonos';
import type { Expense, Payment } from '@/src/types/models';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));

const partes = (amount: number, ids: string[]) =>
  ids.map(userId => ({ userId, amount: amount / ids.length, isPaid: false }));
const base = gasto({ amount: 90000, splits: partes(90000, ['a', 'b', 'c']) });
const sinC = grupo({ memberIds: ['a', 'b'] }); // c ya salió
const con = (over: Partial<Expense>): Expense => ({ ...base, ...over });
const saldado = [pago('pb', 'g-viejo', 'b', 'a', 30000), pago('pc', 'g-viejo', 'c', 'a', 30000)];

const avisa = (despues: Expense, { antes = base, g = sinC, payments = saldado as Payment[] } = {}) =>
  dejaSinExplicar(g, { groups: [g], expenses: [antes], payments }, despues);

it.each([
  ['cambiar el monto', con({ amount: 60000, splits: partes(60000, ['a', 'b', 'c']) })],
  ['borrar', con({ isDeleted: true })],
  ['sacarlo del reparto', con({ splits: partes(90000, ['a', 'b']) })],
  // C queda con el mismo neto, pero ahora le debe a otro: aparecen 300 sin deuda.
  ['cambiar quién pagó', con({ paidById: 'b' })],
])('%s avisa y nombra a quien ya no está', (_t, despues) => {
  expect(avisa(despues)).toEqual(['c']);
});

it('restaurar uno borrado avisa', () => {
  expect(avisa(base, { antes: con({ isDeleted: true }), payments: [] })).toEqual(['c']);
});

// T-400: achicar o cerrar la diferencia no es «va a quedar plata sin saldar».
it.each([
  ['restaurar lo que se borró con aviso', base, con({ isDeleted: true })],
  ['devolver el monto original', base, con({ amount: 60000, splits: partes(60000, ['a', 'b', 'c']) })],
  ['devolver al pagador original', base, con({ paidById: 'b' })],
  ['achicar la diferencia sin cerrarla', con({ amount: 75000, splits: partes(75000, ['a', 'b', 'c']) }),
    con({ amount: 60000, splits: partes(60000, ['a', 'b', 'c']) })],
])('%s no avisa', (_t, despues, antes) => {
  expect(avisa(despues, { antes })).toEqual([]);
});

it('un miembro con id enlazado en el roster no cuenta como salido', () => {
  useAuthStore.setState({ currentUser: { id: 'a' } as never });
  restaurarAlias(['a-viejo']);
  const g = grupo({ memberIds: ['a-viejo', 'b'] });
  expect(avisa(con({ isDeleted: true }), { g })).toEqual(['c']);
});

// El traslado se descuenta del residuo: hay que recalcular, no sólo reemplazar.
it('editar lo trasladado en el grupo nuevo evalúa el saldo pendiente recalculado', () => {
  const viejo = grupo({ memberIds: ['a', 'b'], supersededByGroupId: 'g-nuevo' });
  const nuevo = grupo({ id: 'g-nuevo', memberIds: ['a', 'b'] });
  const traslado = { ...base, id: 'tra_1', groupId: 'g-nuevo' };
  const datos = { groups: [viejo, nuevo], expenses: [base, traslado], payments: [] };
  expect(dejaSinExplicar(nuevo, datos, {
    ...traslado, amount: 120000, splits: partes(120000, ['a', 'b', 'c']),
  })).toEqual([]);
});

it.each([
  ['la descripción, la foto o la categoría', con({ description: 'otra', category: 'other', receiptImageUri: 'f' })],
  ['los otros sin tocar su parte ni quién pagó', con({ splits: [
    { userId: 'a', amount: 20000, isPaid: false }, { userId: 'b', amount: 40000, isPaid: false },
    { userId: 'c', amount: 30000, isPaid: false }] })],
])('cambiar %s no avisa', (_t, despues) => {
  expect(avisa(despues)).toEqual([]);
});

it('con todos en el grupo no avisa', () => {
  const g = grupo({ memberIds: ['a', 'b', 'c'] });
  expect(avisa(con({ paidById: 'b' }), { g })).toEqual([]);
  expect(avisa(con({ isDeleted: true }), { g })).toEqual([]);
});

it('los centavos del redondeo entre varios pagadores no avisan', () => {
  const antes = gasto({
    amount: 100, payers: [{ userId: 'a', amount: 33 }, { userId: 'b', amount: 67 }],
    splits: [{ userId: 'a', amount: 33, isPaid: false }, { userId: 'b', amount: 34, isPaid: false },
      { userId: 'c', amount: 33, isPaid: false }],
  });
  const despues = { ...antes, payers: [{ userId: 'a', amount: 34 }, { userId: 'b', amount: 66 }] };
  expect(avisa(despues, { antes, payments: [] })).toEqual([]);
});

it('un id viejo mío no cuenta como alguien que salió', () => {
  useAuthStore.setState({ currentUser: { id: 'a' } as never });
  restaurarAlias(['a-viejo']);
  const antes = con({ paidById: 'a-viejo', splits: partes(90000, ['a-viejo', 'b']) });
  expect(avisa({ ...antes, isDeleted: true }, { antes, payments: [] })).toEqual([]);
  // Y al avisar por otro, a mí no se me nombra.
  const conC = con({ paidById: 'a-viejo', splits: partes(90000, ['a-viejo', 'b', 'c']) });
  expect(avisa({ ...conC, isDeleted: true }, { antes: conC })).toEqual(['c']);
});
