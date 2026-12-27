import React from 'react';
import { render } from '@testing-library/react-native';
import { ToggleRow } from '@/src/screens/cuenta/components/FilasDeCuenta';

it('el interruptor tiene el nombre de su fila (T-381)', () => {
  const r = render(<ToggleRow label="Gastos nuevos" value onChange={jest.fn()} />);
  expect(r.getByLabelText('Gastos nuevos')).toBeTruthy();
});
