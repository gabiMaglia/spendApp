import { renderHook } from '@testing-library/react-native';
import { useUnaSolaVez } from '@/src/hooks/useUnaSolaVez';

const montar = (accion: (x: string) => boolean) =>
  renderHook(({ abierta }: { abierta: boolean }) => useUnaSolaVez(accion, abierta), {
    initialProps: { abierta: true },
  });

describe('useUnaSolaVez', () => {
  it('después de crear, los toques siguientes no hacen nada', () => {
    const accion = jest.fn(() => true);
    const { result } = montar(accion);
    result.current('a'); result.current('b');
    expect(accion.mock.calls).toEqual([['a']]);
  });

  it('si la rechaza, se puede volver a intentar', () => {
    const accion = jest.fn(() => false);
    const { result } = montar(accion);
    result.current('a'); result.current('a');
    expect(accion).toHaveBeenCalledTimes(2);
  });

  it('si falla con una excepción, se puede volver a intentar', () => {
    const accion = jest.fn((): boolean => { throw new Error('disco'); });
    const { result } = montar(accion);
    expect(() => result.current('a')).toThrow('disco');
    expect(() => result.current('a')).toThrow('disco');
  });

  it('una hoja que se vuelve a abrir puede crear de nuevo; cerrándose, no', () => {
    const accion = jest.fn(() => true);
    const { result, rerender } = montar(accion);
    result.current('a');
    rerender({ abierta: false });
    result.current('a');
    expect(accion).toHaveBeenCalledTimes(1);
    rerender({ abierta: true });
    result.current('b');
    expect(accion).toHaveBeenCalledTimes(2);
  });
});
