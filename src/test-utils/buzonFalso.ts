/**
 * Buzón falso compartido entre teléfonos. Sin imports a propósito: lo carga el
 * mock de `relay` mientras el motor todavía se está importando.
 */
type Sobre = { seq: number; topic: string; payload: string; sender: string; ckey?: string; compactable: boolean };
type Falla = null | 'network' | 'rate_limited';

export const M = {
  box: [] as Sobre[], seq: 0,
  /** Todo envío falla con este motivo. */
  falla: null as Falla,
  /** El envío empieza a fallar apenas la purga se lleva algo (red cortada a mitad). */
  cortarAlPurgar: false,
  purgaFalla: false,
  /** Envíos pedidos, hayan salido o no. */
  intentos: 0,
  /** Teléfono cuya prenda purga. */
  purgaDe: '',
};

export const relayFalso = {
  isRelayConfigured: () => true,
  MAX_PAYLOAD_BYTES: 1048576,
  sendEnvelope: async (topic: string, payload: string, sender: string, compactable: boolean, ckey?: string) => {
    M.intentos++;
    if (M.falla) return { ok: false, reason: M.falla };
    M.seq++;
    if (compactable) M.box = M.box.filter(e => !(e.topic === topic && e.sender === sender && e.ckey === ckey));
    M.box.push({ seq: M.seq, topic, payload, sender, ckey, compactable: !!compactable });
    return { ok: true, seq: M.seq };
  },
  fetchSince: async (topic: string, since: number, exclude?: string, limit = 200) => {
    const all = M.box.filter(e => e.topic === topic && e.seq > since && e.sender !== exclude);
    const envelopes = all.slice(0, limit);
    return { ok: true, envelopes, cursor: envelopes.length ? envelopes[envelopes.length - 1]!.seq : since, more: all.length > envelopes.length };
  },
  deleteMyEnvelopes: async (topic: string) => {
    if (M.purgaFalla) return { ok: false, reason: 'network' };
    const antes = M.box.length;
    M.box = M.box.filter(e => !(e.topic === topic && e.sender === 'dev_' + M.purgaDe));
    if (M.cortarAlPurgar && antes > M.box.length) M.falla = 'network';
    return { ok: true, deleted: antes - M.box.length };
  },
  deleteMyAccount: async () => (M.falla === 'network' ? { ok: false, reason: 'network' } : { ok: true }),
  subscribeTopic: () => () => {},
  getRelayClient: () => null,
};
