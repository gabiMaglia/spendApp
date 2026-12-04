/** T-299 · el adaptador de las RPC `register_push` / `unregister_push`. */
const mockRpc = jest.fn();
let mockCliente: { rpc: jest.Mock } | null = { rpc: mockRpc };
jest.mock('@/src/sync/adaptadores/supabase/relayClient', () => ({ getRelayClient: () => mockCliente }));

import { registrarPushRpc, desregistrarPushRpc } from '../pushPorRpc';

beforeEach(() => { mockRpc.mockReset(); mockCliente = { rpc: mockRpc }; });

describe('registrarPushRpc', () => {
  it('llama a register_push con los cuatro parámetros del contrato', async () => {
    mockRpc.mockResolvedValue({ error: null });
    const r = await registrarPushRpc({ secreto: 's', token: 't', topics: ['x'], lang: 'pt' });
    expect(mockRpc).toHaveBeenCalledWith('register_push', {
      p_reg_secret: 's', p_token: 't', p_topics: ['x'], p_lang: 'pt',
    });
    expect(r).toEqual({ ok: true });
  });

  it('devuelve el code del error del servidor', async () => {
    mockRpc.mockResolvedValue({ error: { code: '22023', message: 'bad' } });
    expect(await registrarPushRpc({ secreto: 's', token: 't', topics: [], lang: 'es' }))
      .toEqual({ ok: false, code: '22023', mensaje: 'bad' });
  });

  it('una excepción de red no escapa', async () => {
    mockRpc.mockRejectedValue(new Error('Network request failed'));
    expect(await registrarPushRpc({ secreto: 's', token: 't', topics: [], lang: 'es' }))
      .toMatchObject({ ok: false });
  });

  it('sin mockCliente (relay sin configurar) falla sin llamar', async () => {
    mockCliente = null;
    expect(await registrarPushRpc({ secreto: 's', token: 't', topics: [], lang: 'es' }))
      .toMatchObject({ ok: false });
    expect(mockRpc).not.toHaveBeenCalled();
  });
});

describe('desregistrarPushRpc', () => {
  it('llama a unregister_push con el secreto', async () => {
    mockRpc.mockResolvedValue({ error: null });
    expect(await desregistrarPushRpc('s')).toEqual({ ok: true });
    expect(mockRpc).toHaveBeenCalledWith('unregister_push', { p_reg_secret: 's' });
  });

  it('una función ausente (servidor sin 013) no es un error de red a reintentar', async () => {
    mockRpc.mockResolvedValue({ error: { code: 'PGRST202', message: 'no function' } });
    const r = await desregistrarPushRpc('s');
    expect(r).toMatchObject({ ok: false, code: 'PGRST202' });
  });
});
