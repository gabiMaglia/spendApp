/** Relay en memoria con la semántica de `seq`, remitente y compactación de la tabla real. */
export function relayDeMentira() {
  const buzones = new Map<string, { seq: number; topic: string; payload: string; sender: string; created_at: string }[]>();
  let seq = 0;
  const estado = { sinRed: false, noSeLee: new Set<string>() };

  return {
    __buzones: buzones,
    __estado: estado,
    __reset: () => { buzones.clear(); seq = 0; estado.sinRed = false; estado.noSeLee.clear(); },
    MAX_PAYLOAD_BYTES: 1_048_576,
    isRelayConfigured: () => true,
    subscribeTopic: () => () => {},
    sendEnvelope: async (
      topic: string, payload: string, sender: string, _compactable?: boolean, ckey?: string,
    ) => {
      if (estado.sinRed) return { ok: false, reason: 'network' };
      // Compactación como el SQL: la versión nueva de un cubo reemplaza a la mía.
      const lista = (buzones.get(topic) ?? [])
        .filter(e => !ckey || e.sender !== sender || (e as { ckey?: string }).ckey !== ckey);
      lista.push({ seq: ++seq, topic, payload, sender, created_at: '', ckey } as (typeof lista)[number]);
      buzones.set(topic, lista);
      return { ok: true, seq };
    },
    fetchSince: async (topic: string, since: number, exclude?: string, limit = 200) => {
      if (estado.noSeLee.has(topic)) return { ok: false, reason: 'network' };
      const todos = (buzones.get(topic) ?? [])
        .filter(e => e.seq > since && (!exclude || e.sender !== exclude))
        .slice(0, limit);
      return {
        ok: true,
        envelopes: todos,
        cursor: todos.length > 0 ? todos[todos.length - 1]!.seq : since,
      };
    },
  };
}
