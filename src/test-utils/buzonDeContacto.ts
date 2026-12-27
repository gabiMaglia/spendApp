/**
 * El buzón de los tests de dos teléfonos por contacto (`dosTelefonosDeContacto`):
 * se le puede cortar la red, un topic o una lectura a la mitad.
 */
export function buzonDeContacto() {
  const buzon = {
    red: true, sobres: new Map<string, { seq: number; payload: string }[]>(), seq: 0,
    caidos: new Set<string>(), pedidos: [] as string[],
    /** Topics donde el envío no entra en un sobre. */
    grandes: new Set<string>(),
    /** La lectura de ese topic se corta después de ese `seq`. */
    corte: undefined as { topic: string; seq: number } | undefined,
  };
  return {
    __buzon: buzon,
    MAX_PAYLOAD_BYTES: 1_048_576,
    isRelayConfigured: () => true,
    subscribeTopic: () => () => {},
    sendEnvelope: async (topic: string, payload: string) => {
      if (!buzon.red) return { ok: false, reason: 'network' };
      if (buzon.grandes.has(topic)) return { ok: false, reason: 'too_large' };
      const seq = ++buzon.seq;
      buzon.sobres.set(topic, [...(buzon.sobres.get(topic) ?? []), { seq, payload }]);
      return { ok: true, seq };
    },
    fetchSince: async (topic: string, desde: number) => {
      buzon.pedidos.push(topic);
      const corte = buzon.corte?.topic === topic ? buzon.corte.seq : undefined;
      if (!buzon.red || buzon.caidos.has(topic) || (corte !== undefined && desde >= corte)) {
        return { ok: false, reason: 'network' };
      }
      const quedan = (buzon.sobres.get(topic) ?? []).filter(s => s.seq > desde);
      const envelopes = quedan.filter(s => corte === undefined || s.seq <= corte);
      return {
        ok: true, envelopes, cursor: envelopes.at(-1)?.seq ?? desde,
        ...(corte !== undefined ? { more: envelopes.length < quedan.length } : {}),
      };
    },
  };
}
