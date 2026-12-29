import { syncedNow } from '@/src/utils/syncedClock';
import type { Candidata, PeerInfo, PorComprobar } from './contactPeers';

/**
 * Las tarjetas que dicen ser una misma persona mientras ninguna está comprobada
 * (T-207). La de la persona real viaja una sola vez: si llega después que la de
 * un impostor y todavía no se la puede comprobar, tirarla la deja afuera para
 * siempre. Se guardan todas hasta que el registro o un QR digan cuál es.
 */
const MAX_OTRAS = 4;

export function candidatas(p: PeerInfo): Candidata[] {
  const { otras = [], comprobadoEl: _c, ...primera } = p;
  return [primera, ...otras];
}

const tieneClaves = (p: Partial<PeerInfo>): boolean => !!p.wrapPublicKey && !!p.identityPublicKey;

/** ¿Alguna clave que tienen los dos es distinta? */
export function chocan(a: Partial<PeerInfo>, b: Partial<PeerInfo>): boolean {
  const distinta = (x?: string, y?: string) => Boolean(x) && Boolean(y) && x !== y;
  return distinta(a.identityPublicKey, b.identityPublicKey) || distinta(a.wrapPublicKey, b.wrapPublicKey);
}

/** Lo que no se nombra (o viene vacío) queda como estaba; `null` lo borra. */
type Cambio = { [K in keyof Candidata]?: Candidata[K] | null } & { otras?: Candidata[] };

/**
 * Todo cambio de un contacto guardado pasa por acá: parte de lo que había, así
 * que nadie borra un campo por no nombrarlo. Las otras candidatas y la fecha no
 * se tocan desde afuera: se van y se pone, solas, cuando queda comprobado.
 */
export function aplicar(previo: PeerInfo | undefined, cambio: Cambio): PeerInfo {
  const nuevo: Record<string, unknown> = { ...previo };
  for (const [campo, valor] of Object.entries(cambio)) {
    if (valor === null) delete nuevo[campo];
    else if (valor) nuevo[campo] = valor;
  }
  if (!nuevo.porComprobar) {
    delete nuevo.otras;
    delete nuevo.perfil;
    if (previo?.porComprobar) nuevo.comprobadoEl = syncedNow();
  }
  return nuevo as PeerInfo;
}

/** Esta candidata entera: lo que ella no trae tampoco queda de la anterior. */
export const entera = (c: Candidata): Cambio => ({
  wrapPublicKey: null, identityPublicKey: null, porComprobar: null, firmada: null, perfil: null,
  ...Object.fromEntries(Object.entries(c).filter(([, v]) => Boolean(v))),
});

export function conCandidatas(p: PeerInfo, [primera, ...otras]: Candidata[]): PeerInfo {
  return aplicar(p, { ...entera(primera!), otras: otras.length > 0 ? otras : undefined });
}

/**
 * Lo guardado más una tarjeta que llegó por el relay. A quien ya se le confía
 * sólo se le completan huecos: por qué, en `savePeerFromCard`.
 */
export function conTarjeta(previo: PeerInfo | undefined, tarjeta: Candidata): PeerInfo {
  const { perfil: _p, ...info } = tarjeta;
  if (!previo) return aplicar(undefined, info);

  if (previo.porComprobar) {
    if (!tieneClaves(info)) return previo; // no sirve para saber quién es
    // Es la persona de verdad, y lo guardado pudo ser de otro.
    return info.porComprobar ? sumarCandidata(previo, tarjeta) : aplicar(previo, entera(info));
  }

  // Con una clave distinta no se completa la otra: quedaría mitad de cada uno.
  if (chocan(previo, info)) return previo;
  const wrapPublicKey = previo.wrapPublicKey ? undefined : info.wrapPublicKey;
  const identityPublicKey = previo.identityPublicKey ? undefined : info.identityPublicKey;
  return aplicar(previo, {
    wrapPublicKey, identityPublicKey, firmada: info.firmada,
    porComprobar: wrapPublicKey || identityPublicKey ? info.porComprobar : undefined,
  });
}

/**
 * El mismo contacto en dos cuentas mías que se unen. Vale la confirmación más
 * nueva: los grupos de esa cuenta esperaron hasta entonces.
 */
export function fusionar(destino: PeerInfo, origen: PeerInfo): PeerInfo {
  const unido = candidatas(origen).reduce(conTarjeta, destino);
  const comprobadoEl = Math.max(unido.comprobadoEl ?? 0, origen.comprobadoEl ?? 0);
  return comprobadoEl > 0 ? { ...unido, comprobadoEl } : unido;
}

/** Qué tan probable es que el registro la termine reconociendo: es lo que decide quién sobra. */
function esperanza(c: Candidata): number {
  if (c.porComprobar === 'no_coincide' || !tieneClaves(c)) return 0;
  return c.firmada ? 2 : 1;
}

function sumarCandidata(p: PeerInfo, nueva: Candidata): PeerInfo {
  const lista = candidatas(p);
  const i = lista.findIndex(c => c.wrapPublicKey === nueva.wrapPublicKey && c.identityPublicKey === nueva.identityPublicKey);
  const incompleta = lista.findIndex(c => !tieneClaves(c) && !chocan(c, nueva));

  if (i >= 0) {
    // Sin firma no agrega nada. Con firma manda entera: el buzón de una tarjeta
    // sin firmar lo pudo poner otro.
    if (nueva.firmada) {
      const antes = lista[i]!;
      const seSabia = antes.firmada && nueva.porComprobar === 'sin_respuesta';
      lista[i] = seSabia ? { ...nueva, porComprobar: antes.porComprobar } : nueva;
    }
  } else if (incompleta >= 0) {
    lista[incompleta] = nueva;
  } else if (lista.length <= MAX_OTRAS) {
    lista.push(nueva);
  } else {
    const peor = lista.reduce((m, c, k) => (esperanza(c) < esperanza(lista[m]!) ? k : m), 0);
    if (esperanza(lista[peor]!) < esperanza(nueva)) lista[peor] = nueva;
  }
  return conCandidatas(p, lista);
}

/** Lo que hay que decirle a la persona. `varios`: más de un teléfono dice ser ella. */
export type Motivo = PorComprobar | 'varios';

export function motivoDe(p: PeerInfo | undefined): 'si' | Motivo {
  if (!p?.porComprobar) return 'si';
  const todas = candidatas(p);
  if (todas.some(c => c.porComprobar === 'sin_respuesta')) return 'sin_respuesta';
  return todas.length > 1 ? 'varios' : p.porComprobar;
}
