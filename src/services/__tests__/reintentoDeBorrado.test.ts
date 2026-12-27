/** T-314 · El borrado pendiente se reintenta solo: al abrir, al volver y con la app abierta. */
import { Alert, AppState } from 'react-native';
import { useAuthStore } from '@/src/store/authStore';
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

it('reacciona enseguida cuando alguien entra, sin esperar al reloj', () => {
  diario.mockReturnValue({});
  const baja = iniciarReintentoDeBorrado();
  useAuthStore.setState({ currentUser: { id: 'u9' } as any });
  expect(reanudar).toHaveBeenCalledTimes(2);
  baja();
  useAuthStore.setState({ currentUser: null });
  expect(reanudar).toHaveBeenCalledTimes(2);
});

it.each(['cancelado', 'abandonado'])('avisa cuando el borrado queda %s', async (aviso) => {
  const alerta = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  reanudar.mockResolvedValueOnce({ aviso });
  const baja = iniciarReintentoDeBorrado();
  await Promise.resolve(); await Promise.resolve();
  expect(alerta).toHaveBeenCalledWith(expect.any(String), expect.stringMatching(/\S/));
  baja();
});

it('el aviso de almacenamiento ilegible sale una sola vez por arranque', async () => {
  const alerta = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  reanudar.mockResolvedValue({ aviso: 'sin_almacen' });
  diario.mockReturnValue({});
  const baja = iniciarReintentoDeBorrado();
  await jest.advanceTimersByTimeAsync(CADA_MS * 3);
  expect(alerta).toHaveBeenCalledTimes(1);
  expect(alerta.mock.calls[0][1]).toContain('almacenamiento');
  baja();
  reanudar.mockResolvedValue(null);
});
