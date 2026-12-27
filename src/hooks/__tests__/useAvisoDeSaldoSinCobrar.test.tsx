/** T-388: avisar sin bloquear, y escribir sólo lo que se confirmó. */
import { renderHook } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { useAvisoDeSaldoSinCobrar } from '@/src/hooks/useAvisoDeSaldoSinCobrar';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { gasto, grupo } from '@/src/test-utils/dosTelefonos';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const alerta = jest.spyOn(Alert, 'alert');
const e = gasto({ id: 'e1' }); // A pagó, A y B a medias
const avisar = () => renderHook(() => useAvisoDeSaldoSinCobrar()).result.current;
const boton = (i: number) => (alerta.mock.calls[0]![2] as { onPress?: () => void }[])[i]!;

beforeEach(() => {
  alerta.mockClear();
  useGroupStore.setState({ groups: [grupo({ memberIds: ['a'] })] }); // B salió
  useExpenseStore.setState({ expenses: [e] });
});

it('avisa y no escribe hasta que se confirma', () => {
  const escribir = jest.fn();
  expect(avisar()('e1', { isDeleted: true }, escribir)).toBe(true);
  expect(escribir).not.toHaveBeenCalled();
  boton(1).onPress!();
  expect(escribir).toHaveBeenCalledTimes(1);
});

it('sin cambio de saldo no avisa: quien llama escribe', () => {
  expect(avisar()('e1', { description: 'otra' }, jest.fn())).toBe(false);
  expect(alerta).not.toHaveBeenCalled();
});

it.each([
  ['el gasto', () => useExpenseStore.setState({ expenses: [{ ...e, amount: 2, updatedAt: e.updatedAt + 1 }] })],
  ['el grupo', () => useGroupStore.setState({ groups: [grupo({ memberIds: ['a', 'b'] })] })],
])('si cambia %s con el aviso abierto no escribe y lo dice', (_t, cambiar) => {
  const escribir = jest.fn();
  avisar()('e1', { isDeleted: true }, escribir);
  cambiar();
  boton(1).onPress!();
  expect(escribir).not.toHaveBeenCalled();
  expect(alerta.mock.calls[1]![0]).toBe('expense.changed_while_confirming_title');
});
