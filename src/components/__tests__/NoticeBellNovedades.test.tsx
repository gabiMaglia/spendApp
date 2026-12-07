import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { NoticeBell } from '../NoticeBell';
import { useNovedadesEnCamino } from '@/src/store/novedadesEnCamino';
import { avisarLectura, registrarRelectura, __resetLecturaTerminada } from '@/src/sync/motor/lecturaTerminada';

jest.mock('@/src/hooks/useAnimacionesReducidas', () => ({ useAnimacionesReducidas: () => true }));

function poner(estado: 'idle' | 'buscando' | 'error', animando = false) {
  useNovedadesEnCamino.setState({ estado, animando });
}

beforeEach(() => {
  useNovedadesEnCamino.getState().reiniciar();
  __resetLecturaTerminada();
  registrarRelectura(jest.fn());
});

describe('NoticeBell según el estado de las novedades (T-309)', () => {
  it('quieto: campana, con su label de siempre y el contador', () => {
    const { getByTestId, queryByTestId } = render(<NoticeBell unread={3} onPress={jest.fn()} />);
    expect(getByTestId('notice-bell').props.accessibilityLabel).toBe('notifications.inbox_open');
    expect(getByTestId('notice-badge')).toBeTruthy();
    expect(queryByTestId('notice-spinner')).toBeNull();
    expect(queryByTestId('notice-error')).toBeNull();
  });

  it('buscando: spinner y label de búsqueda', () => {
    poner('buscando');
    const { getByTestId, queryByTestId } = render(<NoticeBell unread={0} onPress={jest.fn()} />);
    expect(getByTestId('notice-spinner')).toBeTruthy();
    expect(getByTestId('notice-bell').props.accessibilityLabel).toBe('notifications.searching');
    expect(queryByTestId('notice-badge')).toBeNull();
  });

  it('mientras la animación grande viaja, la campana sigue como estaba', () => {
    poner('buscando', true);
    const { queryByTestId } = render(<NoticeBell unread={0} onPress={jest.fn()} />);
    expect(queryByTestId('notice-spinner')).toBeNull();
  });

  it('error: signo de exclamación y label para reintentar', () => {
    poner('error');
    const { getByTestId } = render(<NoticeBell unread={2} onPress={jest.fn()} />);
    expect(getByTestId('notice-error')).toBeTruthy();
    expect(getByTestId('notice-bell').props.accessibilityLabel).toBe('notifications.search_failed');
  });

  it('error: tocar reintenta, no abre la bandeja', () => {
    const releer = jest.fn();
    registrarRelectura(releer);
    poner('error');
    const onPress = jest.fn();
    const { getByTestId } = render(<NoticeBell unread={0} onPress={onPress} />);
    fireEvent.press(getByTestId('notice-bell'));
    expect(onPress).not.toHaveBeenCalled();
    expect(releer).toHaveBeenCalledTimes(1);
    expect(useNovedadesEnCamino.getState().estado).toBe('buscando');
  });

  it('quieto: tocar abre la bandeja', () => {
    const onPress = jest.fn();
    const { getByTestId } = render(<NoticeBell unread={0} onPress={onPress} />);
    fireEvent.press(getByTestId('notice-bell'));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('al terminar bien vuelve la campana con el contador', () => {
    poner('buscando');
    const { getByTestId, queryByTestId, rerender } = render(<NoticeBell unread={0} onPress={jest.fn()} />);
    expect(getByTestId('notice-spinner')).toBeTruthy();
    act(() => { avisarLectura(true); });
    rerender(<NoticeBell unread={2} onPress={jest.fn()} />);
    expect(queryByTestId('notice-spinner')).toBeNull();
    expect(getByTestId('notice-badge')).toBeTruthy();
  });
});
