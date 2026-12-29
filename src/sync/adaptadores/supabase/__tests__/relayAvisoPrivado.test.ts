/**
 * T-147 (D5) · el aviso en vivo es un canal de Broadcast PRIVADO
 * (`envelopes:<topic>`): sólo `authenticated` puede escuchar y NADIE puede
 * publicar desde el cliente. T-424: es el único. El de `postgres_changes` que
 * lo acompañaba no recibe nada desde 011b, que está en producción.
 *
 * ⚠️ Mismo esqueleto de env + `resetModules` que `relayPrenda.test.ts`.
 */
process.env.EXPO_PUBLIC_SUPABASE_URL = 'https://prueba.local';
process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = 'anon-de-prueba';

type Bind = { tipo: string; filtro: unknown; cb: (payload: unknown) => void };
type Canal = { name: string; opts?: { config?: { private?: boolean } }; binds: Bind[] };

let canales: Canal[] = [];
const removeChannel = jest.fn();
const mockCliente = {
  channel: (name: string, opts?: Canal['opts']) => {
    const canal: Canal = { name, opts, binds: [] };
    canales.push(canal);
    const chainable = {
      on: (tipo: string, filtro: unknown, cb: (payload: unknown) => void) => {
        canal.binds.push({ tipo, filtro, cb });
        return chainable;
      },
      subscribe: () => canal,
    };
    return chainable;
  },
  removeChannel,
};
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => mockCliente) }));

let relay: typeof import('../relay');

afterAll(() => {
  delete process.env.EXPO_PUBLIC_SUPABASE_URL;
  delete process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
});

beforeEach(() => {
  jest.resetModules();
  canales = [];
  removeChannel.mockClear();
  relay = require('../relay');
});

it('se suscribe sólo al canal privado de broadcast (T-424)', () => {
  relay.subscribeTopic('T', jest.fn());
  expect(canales.map(c => [c.name, c.opts?.config?.private ?? false])).toEqual([['envelopes:T', true]]);
  expect(canales[0]!.binds).toHaveLength(1);
  expect(canales[0]!.binds[0]).toMatchObject({ tipo: 'broadcast', filtro: { event: 'news' } });
});

it('avisa, y el callback no recibe el sobre', () => {
  const onNews = jest.fn();
  relay.subscribeTopic('T', onNews);
  canales[0]!.binds[0]!.cb({ payload: { secreto: 1 } });
  expect(onNews.mock.calls).toEqual([[]]);
});

it('cortar quita el canal', () => {
  relay.subscribeTopic('T', jest.fn())();
  expect(removeChannel.mock.calls).toEqual([[canales[0]]]);
});
