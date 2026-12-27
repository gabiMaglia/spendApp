import React from 'react';
import { Alert } from 'react-native';
import { render, fireEvent, act } from '@testing-library/react-native';
import { router } from 'expo-router';
import BorrarCuentaScreen from '@/app/settings/borrar-cuenta';
import { deleteAccount } from '@/src/services/deleteAccount';

jest.mock('@/src/services/deleteAccount', () => ({ deleteAccount: jest.fn() }));
jest.mock('expo-router', () => ({ router: { replace: jest.fn(), back: jest.fn() } }));

it('si no se pudo leer el almacenamiento, avisa y no sale de la pantalla', async () => {
  (deleteAccount as jest.Mock).mockResolvedValue({ ok: false, aviso: 'sin_almacen', pendiente: false });
  const alerta = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const { getByText } = render(<BorrarCuentaScreen />);
  fireEvent.press(getByText('account_delete.confirm'));
  await act(async () => { alerta.mock.calls[0][2]![1].onPress!(); });

  expect(alerta).toHaveBeenLastCalledWith('account_delete.title', 'account_delete.sin_almacen');
  expect(router.replace).not.toHaveBeenCalled();
});
