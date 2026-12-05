/** T-299 · el reg_secret: aleatorio, uno por instalación, sólo en SecureStore. */
import * as SecureStore from 'expo-secure-store';
import { leerOCrearSecreto, __resetSecreto } from '../regSecret';

const get = SecureStore.getItemAsync as jest.Mock;
const set = SecureStore.setItemAsync as jest.Mock;

beforeEach(() => { get.mockReset(); set.mockReset(); __resetSecreto(); });

describe('reg_secret', () => {
  it('la primera vez genera 32 bytes en hex (64 chars) y los guarda', async () => {
    get.mockResolvedValue(null);
    const s = await leerOCrearSecreto();
    expect(s).toMatch(/^[0-9a-f]{64}$/);
    expect(set).toHaveBeenCalledWith(expect.any(String), s, expect.anything());
  });

  it('si ya existe lo reusa sin escribir', async () => {
    get.mockResolvedValue('a'.repeat(64));
    expect(await leerOCrearSecreto()).toBe('a'.repeat(64));
    expect(set).not.toHaveBeenCalled();
  });

  it('se lee del llavero una sola vez por corrida', async () => {
    get.mockResolvedValue('a'.repeat(64));
    await leerOCrearSecreto(); await leerOCrearSecreto();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('dos instalaciones no comparten secreto', async () => {
    get.mockResolvedValue(null);
    const a = await leerOCrearSecreto();
    __resetSecreto();
    const b = await leerOCrearSecreto();
    expect(a).not.toBe(b);
  });

  it('si SecureStore no abre: null y NO inventa uno (huérfanos en el servidor)', async () => {
    get.mockRejectedValue(new Error('keychain'));
    expect(await leerOCrearSecreto()).toBeNull();
    expect(set).not.toHaveBeenCalled();
  });

  it('si no puede guardarlo: null (no se registra con un secreto que no sobrevive)', async () => {
    get.mockResolvedValue(null);
    set.mockRejectedValue(new Error('full'));
    expect(await leerOCrearSecreto()).toBeNull();
  });

  it('un valor guardado demasiado corto se descarta y se regenera', async () => {
    get.mockResolvedValue('corto');
    const s = await leerOCrearSecreto();
    expect(s).toMatch(/^[0-9a-f]{64}$/);
  });
});
