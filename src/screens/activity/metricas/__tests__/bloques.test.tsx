import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';
import { BloqueLoQueTeToco } from '@/src/screens/activity/metricas/BloqueLoQueTeToco';
import { BloqueCategorias } from '@/src/screens/activity/metricas/BloqueCategorias';
import { BloqueSemanas } from '@/src/screens/activity/metricas/BloqueSemanas';
import { BloqueQuienPone } from '@/src/screens/activity/metricas/BloqueQuienPone';

describe('BloqueLoQueTeToco', () => {
  it('muestra la variación contra el mes anterior', () => {
    const { getByTestId } = render(<BloqueLoQueTeToco monto={11_200} mesAnterior={10_000} moneda="ARS" nombreMes="octubre" />);
    expect(getByTestId('metricas-delta')).toBeTruthy();
  });

  it('sin mes anterior no muestra comparación', () => {
    const { queryByTestId } = render(<BloqueLoQueTeToco monto={11_200} mesAnterior={0} moneda="ARS" nombreMes="octubre" />);
    expect(queryByTestId('metricas-delta')).toBeNull();
  });

  it('la lectura accesible dice más o menos según el sentido', () => {
    const sube = render(<BloqueLoQueTeToco monto={11_200} mesAnterior={10_000} moneda="ARS" nombreMes="octubre" />);
    expect(sube.getByTestId('metricas-lo-que-te-toco').props.accessibilityLabel).toContain('activity.metrics.a11y_more');
    const baja = render(<BloqueLoQueTeToco monto={5_000} mesAnterior={10_000} moneda="ARS" nombreMes="octubre" />);
    expect(baja.getByTestId('metricas-lo-que-te-toco').props.accessibilityLabel).toContain('activity.metrics.a11y_less');
  });
});

describe('BloqueCategorias', () => {
  it('una fila por categoría, en el orden recibido, con «otras» incluida', () => {
    const { getAllByTestId } = render(<BloqueCategorias moneda="ARS" categorias={[
      { categoria: 'food', monto: 5_000 }, { categoria: 'otras', monto: 1_000 },
    ]} />);
    expect(getAllByTestId(/^metricas-cat-/).map(n => n.props.testID)).toEqual(['metricas-cat-food', 'metricas-cat-otras']);
  });
});

describe('BloqueSemanas', () => {
  it('dibuja las 4 semanas aunque estén en 0', () => {
    const { getAllByTestId } = render(<BloqueSemanas moneda="ARS" semanas={[0, 0, 0, 0]} semanaActual={null} />);
    expect(getAllByTestId(/^metricas-semana-/)).toHaveLength(4);
  });
});

describe('BloqueQuienPone', () => {
  const filas = [{ userId: 'u_sofi', pago: 9_000, leToca: 3_000 }, { userId: 'u_yo', pago: 0, leToca: 3_000 }];
  const grupos = [{ id: 'g1', name: 'Bariloche' }, { id: 'g2', name: 'Asado' }];

  it('una fila por persona con su nombre', () => {
    const { getByTestId, getByText } = render(
      <BloqueQuienPone filas={filas} grupos={grupos} grupoId="g1" onElegirGrupo={jest.fn()} nombreDe={id => (id === 'u_sofi' ? 'Sofi' : 'Vos')} moneda="ARS" />);
    expect(getByTestId('metricas-persona-u_sofi')).toBeTruthy();
    expect(getByText('Sofi')).toBeTruthy();
  });

  it('tocar otro grupo avisa cuál', () => {
    const onElegir = jest.fn();
    const { getByText } = render(
      <BloqueQuienPone filas={filas} grupos={grupos} grupoId="g1" onElegirGrupo={onElegir} nombreDe={() => 'x'} moneda="ARS" />);
    fireEvent.press(getByText('Asado'));
    expect(onElegir).toHaveBeenCalledWith('g2');
  });

  it('con un solo grupo no hay selector: queda su nombre', () => {
    const { getByText } = render(
      <BloqueQuienPone filas={filas} grupos={[grupos[0]]} grupoId="g1" onElegirGrupo={jest.fn()} nombreDe={() => 'x'} moneda="ARS" />);
    expect(getByText('Bariloche')).toBeTruthy();
  });
});
