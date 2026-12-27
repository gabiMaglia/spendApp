import React, { memo } from 'react';
import { Text } from 'react-native';
import { act, render } from '@testing-library/react-native';
import { useNombres } from '@/src/store/selectors';
import { useUserStore } from '@/src/store/userStore';
import type { User } from '@/src/types/models';

/**
 * T-364: el compilador tiraba una dependencia y los nombres quedaban viejos.
 * Jest compila como la app (`jest.config.js`), así que la pantalla de acá abajo
 * memoiza igual que las reales.
 */

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));

const Fila = memo(function Fila({ id, getUserName }: { id: string; getUserName: (id: string) => string }) {
  return <Text>{getUserName(id)}</Text>;
});

function Pantalla() {
  const getUserName = useNombres();
  return <><Fila id="beto" getUserName={getUserName} /><Text>Caro: {getUserName('caro')}</Text></>;
}

const usuario = (id: string, name: string) =>
  ({ id, name, createdAt: 0, updatedAt: 0, isDeleted: false }) as User;

beforeEach(() => {
  useUserStore.setState({ users: [usuario('beto', 'Beto')] });
});

it('renombrar repinta la fila memorizada y un perfil tardío reemplaza a «Usuario»', () => {
  const r = render(<Pantalla />);
  expect(r.getByText('Beto')).toBeTruthy();
  expect(r.getByText('Caro: Usuario')).toBeTruthy();

  act(() => { useUserStore.getState().addOrUpdateUser(usuario('beto', 'Roberto')); });
  expect(r.queryByText('Roberto') !== null).toBe(true);

  act(() => { useUserStore.getState().addOrUpdateUser(usuario('caro', 'Carolina')); });
  expect(r.queryByText('Caro: Carolina') !== null).toBe(true);
});
