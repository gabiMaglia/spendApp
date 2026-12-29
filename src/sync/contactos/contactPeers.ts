import { createSecureStorage } from '@/src/utils/secureStorage';
import { readScoped, writeScoped } from '@/src/store/userScope';
import type { ContactCard } from './contactChannel';
import { syncedNow } from '@/src/utils/syncedClock';
import { candidatas, conCandidatas, sumarCandidata, tieneClaves } from './candidatas';
import { avisarCambioDeContactos } from './oyentesDeContactos';

/**
 * Registro de contactos — salió de `contactChannel.ts` (T-192) para bajarlo
 * de 713 líneas. De cada persona que escaneamos (o que nos escaneó)
 * guardamos su buzón y sus claves públicas. Es lo que permite mandarle
 * cosas después sin volver a vernos la cara — y, sobre todo, verificar que
 * lo que llega es realmente suyo.
 */

const storage = createSecureStorage('users');
const K_PEERS = 'contact_peers_v1';
const K_CARD_SENT = 'card_sent_v1';

export type PeerInfo = {
  secret: string;
  /** X25519: a ella se le envuelven las claves de grupo. */
  wrapPublicKey?: string;
  /** Ed25519: con ella se verifica que lo que llega lo mandó esta persona. */
  identityPublicKey?: string;
  /** Falta saber si es quien dice ser: no se le mandan claves de grupo (T-207). Ausente = confiable. */
  porComprobar?: PorComprobar;
  /** Sus claves llegaron en una tarjeta firmada: desde entonces no se acepta una sin firma. */
  firmada?: boolean;
  /** Otros teléfonos que dicen ser la misma persona, mientras no se sepa cuál es (`candidatas.ts`). */
  otras?: Candidata[];
  /** Cuándo dejó de estar sin comprobar: hasta ahí no se le había entregado nada. */
  comprobadoEl?: number;
};

export type Candidata = Omit<PeerInfo, 'otras' | 'comprobadoEl'> & {
  /** Con qué se presentó. Se usa si resulta ser la persona. */
  perfil?: { name: string; avatar?: string };
};

/**
 * Por qué no se pudo comprobar (T-207 · ADR-019):
 *  - `sin_respuesta`: el servidor no contestó; se reintenta solo.
 *  - `sin_prueba`: invitado, app vieja o cuenta sin anotar: no hay contra qué comparar.
 *  - `no_coincide`: su cuenta tiene teléfonos anotados y éste no es uno de ellos.
 */
export type PorComprobar = 'sin_respuesta' | 'sin_prueba' | 'no_coincide';

/**
 * Verifier R3-3(a): `wrapPublicKey` es una clave pública x25519 — 32 bytes,
 * 64 caracteres hex. `fromHex` (`hexBytes.ts`) NO valida nada: un string
 * corto o con caracteres no-hex produce un `Uint8Array` de largo distinto
 * (o con bytes `NaN`), y recién explota más tarde, dentro de
 * `x25519.getSharedSecret` (`wrapGroupKey`), con un `RangeError` — el PoC del
 * verifier lo reprodujo así. Un contacto puede envenenar esto mandando
 * cualquier string en `wrapPublicKey` de su tarjeta; validar ACÁ, al
 * guardarla, es la primera barrera (la segunda es el `try/catch` de
 * `sendGroupKeyResultado`).
 */
export function esWrapPublicKeyValida(hex: unknown): hex is string {
  return typeof hex === 'string' && /^[0-9a-f]{64}$/i.test(hex);
}

/**
 * Guarda a alguien que tenemos DELANTE: su código lo estamos viendo en su
 * pantalla. Acá sí se pisa lo que hubiera antes — si reinstaló la app y tiene
 * claves nuevas, escanear de nuevo es exactamente cómo se re-verifica.
 *
 * **El gate vive en quien llama, no acá** (T-093 / SEC H-1): un link no es
 * "tenerlo delante", y un QR tampoco alcanza si ya había una clave pinneada
 * distinta (ni siquiera si el contacto está borrado). `app/contact/add.tsx`
 * llama primero a `hasConflictingPinnedKeys` y sólo invoca esta función
 * cuando no hay conflicto — a propósito se deja la función pisando siempre
 * que se la llama, porque otros caminos ya verificaron eso antes.
 */
export function savePeer(userId: string, info: PeerInfo): void {
  if (!info.secret) return;
  const todos = listPeers();
  const previo = todos[userId];
  // Los campos vacíos no borran lo que ya sabíamos: un código viejo sin claves
  // no debe hacernos perder las que ya teníamos.
  const nuevo = { ...previo, ...limpiar(info) };
  // Sus claves las vimos en su pantalla: ya está comprobado. Un código sin
  // claves no dice nada de las que habían llegado por tarjeta.
  if (info.wrapPublicKey && info.identityPublicKey) {
    if (nuevo.porComprobar) nuevo.comprobadoEl = syncedNow();
    delete nuevo.porComprobar;
    delete nuevo.otras;
    if (previo && chocan(previo, info)) delete nuevo.firmada;
  }
  todos[userId] = nuevo;
  escribir(todos);
}

/**
 * Guarda a alguien a partir de una tarjeta que llegó por el relay.
 *
 * **Sólo completa huecos, nunca reemplaza una clave que ya teníamos.** La
 * diferencia con `savePeer` es de confianza y es la más importante del módulo:
 * una tarjeta la puede escribir cualquiera que conozca el buzón — es decir,
 * cualquiera que haya escaneado ese código alguna vez. Si pudiera pisar claves,
 * uno de ellos mandaría una tarjeta diciendo ser otra persona, con SUS claves, y
 * a partir de ahí le entregaríamos claves de grupo creyendo que es quien dice.
 *
 * Consecuencia deliberada: si alguien reinstala la app, hay que volver a
 * escanearlo. Verificar en persona significa eso; aceptar la clave nueva por el
 * mismo canal que se quiere proteger no verificaría nada.
 */
export function savePeerFromCard(userId: string, tarjeta: Candidata): void {
  if (!tarjeta.secret) return;
  const { perfil: _p, ...info } = tarjeta;
  const todos = listPeers();
  const previo = todos[userId];

  // T-207: la excepción. Lo guardado estaba sin comprobar y esto sí lo está:
  // es la persona de verdad, y lo anterior pudo ser de otro.
  if (!previo || (previo.porComprobar && !info.porComprobar && tieneClaves(info))) {
    todos[userId] = limpiar(previo ? { ...info, comprobadoEl: syncedNow() } : info);
    escribir(todos);
    return;
  }

  // Ninguna de las dos está comprobada: no se elige, se guardan las dos.
  if (previo.porComprobar && info.porComprobar && tieneClaves(previo) && tieneClaves(info)) {
    todos[userId] = sumarCandidata(previo, limpiar(tarjeta));
    escribir(todos);
    return;
  }

  // Con una clave distinta no se completa la otra: quedaría mitad de cada uno.
  if (chocan(previo, info)) return;

  const trajoClaves = (!previo.wrapPublicKey && !!info.wrapPublicKey)
    || (!previo.identityPublicKey && !!info.identityPublicKey);
  const mandaLaNueva = previo.porComprobar ? info.firmada || !previo.firmada : trajoClaves;
  todos[userId] = limpiar({
    secret:            previo.secret            ?? info.secret,
    wrapPublicKey:     previo.wrapPublicKey     ?? info.wrapPublicKey,
    identityPublicKey: previo.identityPublicKey ?? info.identityPublicKey,
    porComprobar:      mandaLaNueva ? info.porComprobar : previo.porComprobar,
    firmada:           previo.firmada || info.firmada,
  });
  escribir(todos);
}

/** ¿Alguna clave que tienen los dos es distinta? */
export function chocan(a: Partial<PeerInfo>, b: Partial<PeerInfo>): boolean {
  const distinta = (x?: string, y?: string) => Boolean(x) && Boolean(y) && x !== y;
  return distinta(a.identityPublicKey, b.identityPublicKey) || distinta(a.wrapPublicKey, b.wrapPublicKey);
}

// ── Contactos sin comprobar (T-207) ──────────────────────────────────────
function escribir(peers: Record<string, PeerInfo>): void {
  writeScoped(storage, K_PEERS, JSON.stringify(peers));
  avisarCambioDeContactos();
}

/** Lo guardado, tal cual: cambia si cambió algún contacto o la cuenta. */
export const fotoDeContactos = (): string => readScoped(storage, K_PEERS) ?? '';

export function contactosPorComprobar(): Record<string, PeerInfo> {
  return Object.fromEntries(Object.entries(listPeers()).filter(([, p]) => p.porComprobar));
}

/**
 * Lo que contestó el registro, por identidad. Devuelve la reconocida, si hay:
 * queda sola y comprobada. Lo que cambió mientras se preguntaba no se toca.
 */
export function anotarComprobacion(userId: string, respuestas: Record<string, 'si' | PorComprobar>): Candidata | null {
  const todos = listPeers();
  const peer = todos[userId];
  if (!peer?.porComprobar) return null;
  const lista = candidatas(peer).map(c => {
    const r = c.firmada && c.identityPublicKey ? respuestas[c.identityPublicKey] : undefined;
    // Sin respuesta sigue valiendo lo último que se supo.
    return { c: r && r !== 'si' && r !== 'sin_respuesta' ? { ...c, porComprobar: r } : c, es: r === 'si' };
  });
  const suya = lista.find(x => x.es)?.c;
  if (suya) {
    const { porComprobar: _q, perfil: _p, ...limpia } = suya;
    todos[userId] = { ...limpia, comprobadoEl: syncedNow() };
  } else {
    todos[userId] = conCandidatas(lista.map(x => x.c));
  }
  escribir(todos);
  return suya ?? null;
}

/** «Confiar igual»: lo decidió la persona. `false` si hay más de una y no se sabe en cuál. */
export function confiarEnContacto(userId: string): boolean {
  const todos = listPeers();
  const peer = todos[userId];
  if (!peer?.porComprobar || peer.otras) return false;
  delete peer.porComprobar;
  peer.comprobadoEl = syncedNow();
  escribir(todos);
  return true;
}

/** Saca los campos vacíos, para que no pisen datos buenos al mezclar. */
function limpiar<T extends object>(info: T): T {
  return Object.fromEntries(
    Object.entries(info).filter(([, v]) => Boolean(v)),
  ) as T;
}

/**
 * Huella de lo que al otro lado le importa de mi tarjeta.
 *
 * `sentAt` y `contactSecret` quedan AFUERA a propósito: el primero cambia en
 * cada llamada y haría que todo arranque pareciera un cambio, que es justo lo
 * que esto evita.
 */
export function cardFingerprint(card: ContactCard): string {
  // La foto entra en la huella: si no, cambiarla no se detectaría como un
  // cambio de tarjeta y no se reenviaría a nadie — exactamente el mecanismo
  // por el que hoy se propaga el nombre.
  return [
    card.userId, card.name,
    card.wrapPublicKey, card.identityPublicKey, card.avatar ?? '',
    // T-207: al actualizar, la tarjeta firmada sale una vez para todos.
    card.firma ? 'firmada' : '',
  ].join('|');
}

export function tarjetasEnviadas(): Record<string, string> {
  const raw = readScoped(storage, K_CARD_SENT);
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, string>;
  } catch {
    return {}; // dato corrupto: se reenvía de más, nunca de menos
  }
}

/** ¿Este contacto ya tiene ESTA versión de mi tarjeta? */
export function cardYaEnviada(userId: string, huella: string): boolean {
  return tarjetasEnviadas()[userId] === huella;
}

/**
 * Se marca SÓLO cuando el envío salió bien. Es lo que hace que un fallo de red
 * se reintente al próximo arranque en vez de perderse: el modo de falla que
 * teníamos era exactamente ese, y en silencio.
 */
export function marcarCardEnviada(userId: string, huella: string): void {
  const todas = tarjetasEnviadas();
  todas[userId] = huella;
  writeScoped(storage, K_CARD_SENT, JSON.stringify(todas));
}

export function listPeers(): Record<string, PeerInfo> {
  // Prototipo nulo: los ids vienen de afuera, y `getPeer('constructor')` devolvía
  // `Function` (T-098 · SEC L-3). Ojo con nombrar la otra forma de hacer esto
  // acá arriba: el guard de `accountCoverage.test.ts` la toma como "esto cachea
  // en memoria" (heurística pensada para el `create` de zustand), y este objeto
  // es efímero — no hay nada que soltar al cambiar de cuenta.
  const tabla: Record<string, PeerInfo> = Object.setPrototypeOf({}, null);
  const raw = readScoped(storage, K_PEERS);
  if (!raw) return tabla;
  try {
    return Object.assign(tabla, JSON.parse(raw) as Record<string, PeerInfo>);
  } catch {
    return tabla; // dato corrupto: se degrada a "no conozco a nadie", no rompe
  }
}

export function getPeer(userId: string): PeerInfo | undefined {
  return listPeers()[userId];
}

/**
 * ¿Lo que llegó (QR o link) pisaría una clave que ya teníamos pinneada?
 *
 * De sólo lectura: no persiste nada. Es el gate que `app/contact/add.tsx`
 * corre ANTES de `savePeer`, para los dos orígenes por igual (T-093 / SEC
 * H-1). Sin peer previo, o si el previo no tenía esa clave todavía, no hay
 * nada que pisar — completar un hueco no es un conflicto. El peer sobrevive
 * al borrado (tombstone) del contacto en `userStore` (`removeUser` no lo
 * toca), así que esto también protege a un contacto ya borrado.
 */
export function hasConflictingPinnedKeys(userId: string, incoming: PeerInfo): boolean {
  const previo = getPeer(userId);
  return previo ? chocan(previo, incoming) : false;
}

export function peerSecret(userId: string): string | undefined {
  return getPeer(userId)?.secret;
}

/**
 * Todo lo que hace falta para reconstruir la lista de contactos en otro
 * dispositivo (T-213): los peers y el acuse de tarjeta enviada. El secreto
 * de contacto PROPIO no está acá — vive en `contactChannel.ts`, que compone
 * este resultado con el suyo (`exportarContactos`).
 */
export function exportarPeers(): { peers: Record<string, PeerInfo>; cardSent: Record<string, string> } {
  return { peers: listPeers(), cardSent: tarjetasEnviadas() };
}

/**
 * Restaura peers + acuse de tarjeta tal cual vienen del backup —
 * REEMPLAZO, no unión (mismo criterio RESTORE que el resto de `applyBackup`;
 * a diferencia de `savePeer`/`savePeerFromCard`, que sólo completan huecos).
 */
export function restaurarPeers(peers: Record<string, PeerInfo>, cardSent: Record<string, string>): void {
  escribir(peers);
  writeScoped(storage, K_CARD_SENT, JSON.stringify(cardSent));
}
