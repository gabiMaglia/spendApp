import React from 'react';
import { Alert } from 'react-native';
import { render, fireEvent, act } from '@testing-library/react-native';
import { router } from 'expo-router';
import BorrarCuentaScreen from '@/app/settings/borrar-cuenta';
import { deleteAccount } from '@/src/services/deleteAccount';
import { useAuthStore } from '@/src/store/authStore';
import { createStorage } from '@/src/utils/createStorage';

jest.mock('@/src/services/deleteAccount', () => ({ deleteAccount: jest.fn() }));
jest.mock('expo-router', () => ({ router: { replace: jest.fn(), back: jest.fn() } }));

const caido = { ok: false, aviso: 'sin_almacen', pendiente: false };
const conWeb = 'account_delete.sin_almacen\n\naccount_delete.sin_almacen_web';
let alerta: jest.SpyInstance;

beforeEach(() => {
  createStorage('settings').clearAll();
  useAuthStore.setState({ currentUser: { id: 'u1', authProvider: 'google' } as never });
  (deleteAccount as jest.Mock).mockResolvedValue(caido);
  (router.replace as jest.Mock).mockClear();
  alerta = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => alerta.mockRestore());

/** Entrar a la pantalla, confirmar, y devolver lo que dijo. */
async function intentar(): Promise<string> {
  const { getByText, unmount } = render(<BorrarCuentaScreen />);
  fireEvent.press(getByText('account_delete.confirm'));
  await act(async () => { alerta.mock.calls.at(-1)![2]![1].onPress!(); });
  unmount();
  return alerta.mock.calls.at(-1)![1];
}

it('si no se pudo leer el almacenamiento, avisa y no sale de la pantalla', async () => {
  expect(await intentar()).toBe('account_delete.sin_almacen');
  expect(router.replace).not.toHaveBeenCalled();
});

it('si vuelve a pasar, aunque se haya cerrado la app, manda a la página web', async () => {
  await intentar();
  expect(await intentar()).toBe(conWeb);
});

it('a un invitado no: la página pide el mail de Google o Apple', async () => {
  useAuthStore.setState({ currentUser: { id: 'i1', authProvider: 'guest' } as never });
  await intentar();
  expect(await intentar()).toBe('account_delete.sin_almacen');
});

it('un borrado que sí empezó olvida la falla anterior', async () => {
  await intentar();
  (deleteAccount as jest.Mock).mockResolvedValueOnce({ ok: true, pendiente: false });
  await intentar();
  expect(await intentar()).toBe('account_delete.sin_almacen');
});
