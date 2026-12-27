import React from 'react';
import { act, render } from '@testing-library/react-native';
import { compilarComoLaApp } from '@/src/test-utils/compilarComoLaApp';
import { useUserStore } from '@/src/store/userStore';
import type { User } from '@/src/types/models';

/** T-364: lo que corre en el teléfono está compilado; esto lo corre así. */

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));

const PANTALLA = `
import { memo } from 'react';
import { Text } from 'react-native';
import { useNombres } from './selectors';

const Fila = memo(function Fila({ id, getUserName }) {
  return <Text>{getUserName(id)}</Text>;
});

export function Pantalla() {
  const getUserName = useNombres();
  return <><Fila id="beto" getUserName={getUserName} /><Text>Caro: {getUserName('caro')}</Text></>;
}
`;

const usuario = (id: string, name: string) =>
  ({ id, name, createdAt: 0, updatedAt: 0, isDeleted: false }) as User;

function pantalla() {
  const selectors = compilarComoLaApp('src/store/selectors.ts');
  jest.doMock('@/src/store/selectors', () => selectors.modulo);
  const fixture = compilarComoLaApp('src/store/pantallaDePrueba.tsx', PANTALLA);
  expect(fixture.codigo).toContain('react/compiler-runtime');
  return fixture.modulo.Pantalla as React.ComponentType;
}

beforeEach(() => {
  useUserStore.setState({ users: [usuario('beto', 'Beto')] });
});

it('renombrar repinta la fila memorizada y un perfil tardío reemplaza a «Usuario»', () => {
  const Pantalla = pantalla();
  const r = render(<Pantalla />);
  expect(r.getByText('Beto')).toBeTruthy();
  expect(r.getByText('Caro: Usuario')).toBeTruthy();

  act(() => { useUserStore.getState().addOrUpdateUser(usuario('beto', 'Roberto')); });
  expect(r.queryByText('Roberto') !== null).toBe(true);

  act(() => { useUserStore.getState().addOrUpdateUser(usuario('caro', 'Carolina')); });
  expect(r.queryByText('Caro: Carolina') !== null).toBe(true);
});
