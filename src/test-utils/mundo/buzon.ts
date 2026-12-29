/**
 * Buzón en memoria de la simulación de varios teléfonos (auditoría 2026-12-26):
 * compacta como el SQL y se le pueden provocar fallos de envío y de lectura.
 */
export type Env = { seq: number; topic: string; payload: string; sender: string; ckey?: string; compactable: boolean; estado: boolean };
export const M = {
  box: [] as Env[], seq: 0, sendFail: 0, sendLost: 0, fetchFail: 0, rnd: Math.random as () => number,
  /** Falla sólo el estado de los grupos (lo que se manda con señal de corte), no las claves. */
  sinEstado: false,
  page: 0,
  /** La lectura del estado de un grupo (no la de claves) se corta después de ese `seq`. */
  corte: 0,
  /** El estado viejo sigue en el buzón, como el que subió otro teléfono. */
  sinCompactar: false,
};
export function vaciarBuzon(): void {
  Object.assign(M, { box: [], seq: 0, sendFail: 0, sendLost: 0, fetchFail: 0, rnd: () => 0.99, sinEstado: false, page: 0, corte: 0, sinCompactar: false });
}
export const relayMock = {
  isRelayConfigured: () => true,
  MAX_PAYLOAD_BYTES: 1048576,
  sendEnvelope: async (topic: string, payload: string, sender: string, compactable: boolean, ckey?: string, signal?: AbortSignal) => {
    const estado = !!compactable && !!signal;
    if (M.sinEstado && estado) return { ok: false, reason: 'network' };
    if (M.rnd() < M.sendFail) return { ok: false, reason: 'network' };
    M.seq++;
    if (compactable && !M.sinCompactar) M.box = M.box.filter(e => !(e.topic === topic && e.sender === sender && e.ckey === ckey));
    M.box.push({ seq: M.seq, topic, payload, sender, ckey, compactable: !!compactable, estado });
    if (M.rnd() < M.sendLost) return { ok: false, reason: 'network' };
    return { ok: true, seq: M.seq };
  },
  fetchSince: async (topic: string, since: number, exclude?: string, limit = 200) => {
    const corte = M.box.some(e => e.topic === topic && e.estado) ? M.corte : 0;
    if (M.rnd() < M.fetchFail || (corte && since >= corte)) return { ok: false, reason: 'network' };
    const all = M.box.filter(e => e.topic === topic && e.seq > since && e.sender !== exclude);
    const envelopes = all.filter(e => !corte || e.seq <= corte).slice(0, M.page || limit);
    return { ok: true, envelopes, cursor: envelopes.length ? envelopes[envelopes.length - 1]!.seq : since, more: all.length > envelopes.length };
  },
  deleteMyEnvelopes: async () => ({ ok: true, deleted: 0 }),
  deleteMyAccount: async () => ({ ok: true }),
  subscribeTopic: () => () => {},
  getRelayClient: () => null,
};
