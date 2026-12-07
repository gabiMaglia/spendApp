import React from 'react';
import { render } from '@testing-library/react-native';
import { NovedadesOverlay } from '../NovedadesOverlay';
import { useNovedadesEnCamino } from '@/src/store/novedadesEnCamino';
import { registrarRelectura, __resetLecturaTerminada } from '@/src/sync/motor/lecturaTerminada';

let mockReducida: boolean | null = false;
jest.mock('@/src/hooks/useAnimacionesReducidas', () => ({ useAnimacionesReducidas: () => mockReducida }));

beforeEach(() => {
  mockReducida = false;
  useNovedadesEnCamino.getState().reiniciar();
  __resetLecturaTerminada();
  registrarRelectura(jest.fn());
});

describe('overlay de novedades en camino (T-309)', () => {
  it('sin tap en una push no dibuja nada', () => {
    const { queryByTestId } = render(<NovedadesOverlay />);
    expect(queryByTestId('novedades-overlay')).toBeNull();
  });

  it('tras el tap muestra «Buscando novedades…»', () => {
    useNovedadesEnCamino.getState().iniciarPorPush();
    const { getByText } = render(<NovedadesOverlay />);
    expect(getByText('notifications.searching_title')).toBeTruthy();
  });

  it('con reducir movimiento no hay overlay: la campana toma el spinner directo', () => {
    mockReducida = true;
    useNovedadesEnCamino.getState().iniciarPorPush();
    render(<NovedadesOverlay />);
    expect(useNovedadesEnCamino.getState().animando).toBe(false);
    expect(useNovedadesEnCamino.getState().estado).toBe('buscando');
  });

  it('mientras no se sabe si hay que reducir, espera sin terminar', () => {
    mockReducida = null;
    useNovedadesEnCamino.getState().iniciarPorPush();
    render(<NovedadesOverlay />);
    expect(useNovedadesEnCamino.getState().animando).toBe(true);
  });
});
