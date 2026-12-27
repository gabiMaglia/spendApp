/**
 * Buzón falso compartido entre teléfonos. Sin imports a propósito: lo carga el
 * mock de `relay` mientras el motor todavía se está importando.
 */
type Sobre = { seq: number; topic: string; payload: string; sender: string; ckey?: string; compactable: boolean };
/** `network`: sin red (no se lee). `rechazo`: con red, el servidor no acepta. */
type Falla = null | 'network' | 'rechazo' | 'rate_limited';

export const M = {
  box: [] as Sobre[], seq: 0,
  /** Todo envío falla con este motivo. */
  falla: null as Falla,
  /** Envíos que quedan antes de que la cuota corte. */
  cupo: Infinity,
  cuentasBorradas: 0,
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
    if (M.falla) return { ok: false, reason: M.falla === 'rechazo' ? 'network' : M.falla };
    if (M.cupo <= 0) return { ok: false, reason: 'rate_limited' };
    M.cupo--;
    M.seq++;
    if (compactable) M.box = M.box.filter(e => !(e.topic === topic && e.sender === sender && e.ckey === ckey));
    M.box.push({ seq: M.seq, topic, payload, sender, ckey, compactable: !!compactable });
    return { ok: true, seq: M.seq };
  },
  fetchSince: async (topic: string, since: number, exclude?: string, limit = 200) => {
    if (M.falla === 'network') return { ok: false, reason: 'network' };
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
  deleteMyAccount: async () => {
    if (M.falla === 'network') return { ok: false, reason: 'network' };
    M.cuentasBorradas++;
    return { ok: true };
  },
  subscribeTopic: () => () => {},
  getRelayClient: () => null,
};
