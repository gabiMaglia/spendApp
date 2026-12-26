/** T-314 · El borrado pendiente se reintenta solo: al abrir, al volver y con la app abierta. */
import { AppState } from 'react-native';
import { resumePendingDeletion } from '../deleteAccount';
import { readJournal } from '@/src/store/deleteJournal';
import { iniciarReintentoDeBorrado, CADA_MS } from '../reintentoDeBorrado';

jest.mock('../deleteAccount', () => ({ resumePendingDeletion: jest.fn(async () => null) }));
jest.mock('@/src/store/deleteJournal', () => ({ readJournal: jest.fn(() => null) }));

const reanudar = resumePendingDeletion as jest.Mock;
const diario = readJournal as jest.Mock;
let alCambiar: (e: string) => void = () => {};
const quitar = jest.fn();

beforeEach(() => {
  jest.useFakeTimers();
  reanudar.mockClear();
  quitar.mockClear();
  diario.mockReturnValue(null);
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_t, cb: any) => { alCambiar = cb; return { remove: quitar } as any; });
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

it('corre al arrancar y cada vez que la app vuelve al frente', () => {
  const baja = iniciarReintentoDeBorrado();
  expect(reanudar).toHaveBeenCalledTimes(1);
  alCambiar('background');
  expect(reanudar).toHaveBeenCalledTimes(1);
  alCambiar('active');
  expect(reanudar).toHaveBeenCalledTimes(2);
  baja();
});

it('con la app abierta sólo insiste si queda un diario (así se entera de que volvió la red)', () => {
  const baja = iniciarReintentoDeBorrado();
  jest.advanceTimersByTime(CADA_MS);
  expect(reanudar).toHaveBeenCalledTimes(1);
  diario.mockReturnValue({});
  jest.advanceTimersByTime(CADA_MS);
  expect(reanudar).toHaveBeenCalledTimes(2);
  baja();
});

it('la baja corta el reloj y la suscripción', () => {
  diario.mockReturnValue({});
  iniciarReintentoDeBorrado()();
  jest.advanceTimersByTime(CADA_MS * 3);
  expect(reanudar).toHaveBeenCalledTimes(1);
  expect(quitar).toHaveBeenCalled();
});
