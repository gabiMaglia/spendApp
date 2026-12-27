import { ausentesAfectados } from '@/src/algorithms/saldoSinCobrar';
import { gasto } from '@/src/test-utils/dosTelefonos';
import type { Expense } from '@/src/types/models';

const partes = (amount: number, ids: string[]) =>
  ids.map(userId => ({ userId, amount: amount / ids.length, isPaid: false }));
const base = gasto({ amount: 90000, splits: partes(90000, ['a', 'b', 'c']) });
const miembros = ['a', 'b']; // c ya salió
const con = (over: Partial<Expense>): Expense => ({ ...base, ...over });

it.each([
  ['cambiar el monto', con({ amount: 60000, splits: partes(60000, ['a', 'b', 'c']) })],
  ['borrar', con({ isDeleted: true })],
  ['sacarlo del reparto', con({ splits: partes(90000, ['a', 'b']) })],
  ['cambiar la moneda', con({ currency: 'USD' })],
])('%s avisa: cambia el saldo de quien ya no está', (_t, despues) => {
  expect(ausentesAfectados(miembros, base, despues)).toEqual(['c']);
});

it('restaurar uno borrado avisa', () => {
  expect(ausentesAfectados(miembros, con({ isDeleted: true }), base)).toEqual(['c']);
});

it('también cuando quien ya no está es el pagador', () => {
  expect(ausentesAfectados(['b', 'c'], base, con({ isDeleted: true }))).toEqual(['a']);
});

it.each([
  ['la descripción, la foto o la categoría', con({ description: 'otra', category: 'other', receiptImageUri: 'f' })],
  ['un cambio que deja igual su parte', con({ splits: [
    { userId: 'a', amount: 20000, isPaid: false }, { userId: 'b', amount: 40000, isPaid: false },
    { userId: 'c', amount: 30000, isPaid: false }] })],
])('cambiar %s no avisa', (_t, despues) => {
  expect(ausentesAfectados(miembros, base, despues)).toEqual([]);
});

it('con todos en el grupo no avisa', () => {
  expect(ausentesAfectados(['a', 'b', 'c'], base, con({ isDeleted: true }))).toEqual([]);
});
