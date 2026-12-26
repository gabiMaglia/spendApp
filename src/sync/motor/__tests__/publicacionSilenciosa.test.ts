/**
 * T-299 (ADR-018, H-6) · La publicación puede pedirse «silenciosa» (backup,
 * borrar cuenta): publica igual, pero el servidor no debe tocar timbre.
 * Si una edición normal cae en la misma ventana de debounce, GANA el aviso.
 */
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/adaptadores/supabase/relay', () => ({
  isRelayConfigured: () => true,
  getRelayClient: () => null,
  esFuncionAusente: () => false,
}));
jest.mock('../relaySync', () => ({
  publishToGroup: jest.fn(async () => ({ ok: true, seq: 1 })),
}));
jest.mock('@/src/services/notifications', () => ({ announce: jest.fn(async () => {}) }));

import { schedulePublish, publishNow, cancelPendingPublishes, PUBLISH_DEBOUNCE_MS } from '../agendaDePublicacion';
import { publishToGroup } from '../relaySync';
import { useAuthStore } from '@/src/store/authStore';

const mock = publishToGroup as jest.Mock;

beforeEach(() => {
  jest.useFakeTimers();
  mock.mockClear();
  useAuthStore.setState({ currentUser: { id: 'u1', name: 'U' } as never });
});
afterEach(() => { cancelPendingPublishes(); jest.useRealTimers(); });

const optsDeLaUltimaLlamada = () => mock.mock.calls.at(-1)![3];

describe('publicación silenciosa', () => {
  it('publishNow sin opciones avisa; con notificar:false, no', async () => {
    await publishNow('g1');
    expect(optsDeLaUltimaLlamada()).toEqual({ notificar: true });
    await publishNow('g1', { notificar: false });
    expect(optsDeLaUltimaLlamada()).toEqual({ notificar: false });
  });

  it('schedulePublish silencioso publica sin avisar', async () => {
    schedulePublish('g1', 0, { silenciosa: true });
    await jest.advanceTimersByTimeAsync(1);
    expect(optsDeLaUltimaLlamada()).toEqual({ notificar: false });
  });

  it('una edición normal en la misma ventana vuelve a avisar', async () => {
    schedulePublish('g1', PUBLISH_DEBOUNCE_MS, { silenciosa: true });
    schedulePublish('g1');
    await jest.advanceTimersByTimeAsync(PUBLISH_DEBOUNCE_MS + 1);
    expect(mock).toHaveBeenCalledTimes(1);
    expect(optsDeLaUltimaLlamada()).toEqual({ notificar: true });
  });

  it('el aviso silencioso posterior no apaga uno ya pedido', async () => {
    schedulePublish('g1');
    schedulePublish('g1', PUBLISH_DEBOUNCE_MS, { silenciosa: true });
    await jest.advanceTimersByTimeAsync(PUBLISH_DEBOUNCE_MS + 1);
    expect(optsDeLaUltimaLlamada()).toEqual({ notificar: true });
  });
});

// T-311: la marca es persistente, no de la ventana de debounce.
describe('una publicación silenciosa que falla', () => {
  it('sigue silenciosa en el reintento', async () => {
    mock.mockResolvedValueOnce({ ok: false, reason: 'network' });
    schedulePublish('g-sil', 0, { silenciosa: true });
    await jest.advanceTimersByTimeAsync(1);
    await publishNow('g-sil');
    expect(optsDeLaUltimaLlamada()).toEqual({ notificar: false });
  });

  it('publicada con éxito, la siguiente vuelve a avisar', async () => {
    await publishNow('g-sil2', { notificar: false });
    await publishNow('g-sil2');
    expect(optsDeLaUltimaLlamada()).toEqual({ notificar: true });
  });
});
