import type { Candidata, PeerInfo, PorComprobar } from './contactPeers';

/**
 * Las tarjetas que dicen ser una misma persona mientras ninguna está comprobada
 * (T-207). La de la persona real viaja una sola vez: si llega después que la de
 * un impostor y todavía no se la puede comprobar, tirarla la deja afuera para
 * siempre. Se guardan todas hasta que el registro o un QR digan cuál es.
 */
const MAX_OTRAS = 4;

export function candidatas(p: PeerInfo): Candidata[] {
  const { otras = [], ...primera } = p;
  return [primera, ...otras];
}

export function conCandidatas([primera, ...otras]: Candidata[]): PeerInfo {
  return otras.length > 0 ? { ...primera!, otras } : primera!;
}

export const tieneClaves = (p: Partial<PeerInfo>): boolean => !!p.wrapPublicKey && !!p.identityPublicKey;

/** Qué tan probable es que el registro la termine reconociendo: es lo que decide quién sobra. */
function esperanza(c: Candidata): number {
  if (c.porComprobar === 'no_coincide') return 0;
  return c.firmada ? 2 : 1;
}

export function sumarCandidata(p: PeerInfo, nueva: Candidata): PeerInfo {
  const lista = candidatas(p);
  const i = lista.findIndex(c => c.wrapPublicKey === nueva.wrapPublicKey && c.identityPublicKey === nueva.identityPublicKey);

  if (i >= 0) {
    // Sin firma no agrega nada. Con firma manda entera: el buzón de una tarjeta
    // sin firmar lo pudo poner otro.
    if (nueva.firmada) {
      const antes = lista[i]!;
      const seSabia = antes.firmada && nueva.porComprobar === 'sin_respuesta';
      lista[i] = seSabia ? { ...nueva, porComprobar: antes.porComprobar } : nueva;
    }
  } else if (lista.length <= MAX_OTRAS) {
    lista.push(nueva);
  } else {
    const peor = lista.reduce((m, c, k) => (esperanza(c) < esperanza(lista[m]!) ? k : m), 0);
    if (esperanza(lista[peor]!) < esperanza(nueva)) lista[peor] = nueva;
  }
  return conCandidatas(lista);
}

/** Lo que hay que decirle a la persona. `varios`: más de un teléfono dice ser ella. */
export type Motivo = PorComprobar | 'varios';

export function motivoDe(p: PeerInfo | undefined): 'si' | Motivo {
  if (!p?.porComprobar) return 'si';
  const todas = candidatas(p);
  if (todas.some(c => c.porComprobar === 'sin_respuesta')) return 'sin_respuesta';
  return todas.length > 1 ? 'varios' : p.porComprobar;
}
