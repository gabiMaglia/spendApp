import { candidatas, sumarCandidata, tieneClaves } from '@/src/sync/contactos/candidatas';
import type { PeerInfo } from '@/src/sync/contactos/contactPeers';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { createStorage } from '@/src/utils/createStorage';
import { mergeAccountData, type MergeReport, type ReglaDeFusion } from '../mergeAccountData';
import { mergeProviderUser } from '@/src/utils/mergeProviderUser';
import { fusionarPersonalesDeCuenta } from '../mergePersonalPure';
import type { User } from '@/src/types/models';
import type { Llegada } from '@/src/sync/contactos/llegadas';
import {
  SETTINGS_KEYS, SETTINGS_STRING_KEYS, RANURAS_FUSION, kSetting, kGroupKeys, kContactPeers, kPersonalBudget, kProfile, kLlegadas,
} from './ranuras';

/**
 * Las preferencias son booleanos sueltos, no una lista, así que tampoco pasan
 * por `mergeAccountData`. Sin esto los toggles volvían al default al enlazar.
 * Gana el destino: sólo se adopta la preferencia del origen si el destino nunca
 * la configuró (no se pisa una elección explícita del usuario).
 */
export function mergeSettings(fromAccountId: string, toAccountId: string): void {
  if (fromAccountId === toAccountId) return;
  const storage = createStorage('settings');

  for (const key of SETTINGS_KEYS) {
    const target = storage.getBoolean(kSetting[key]!(toAccountId));
    if (target !== undefined) continue;

    const source = storage.getBoolean(kSetting[key]!(fromAccountId));
    if (source !== undefined) storage.set(kSetting[key]!(toAccountId), source);
  }

  // Misma semántica que arriba: sólo se adopta si el destino no eligió nada.
  // Nunca se pisa una preferencia que el usuario ya fijó en esta cuenta.
  for (const key of SETTINGS_STRING_KEYS) {
    if (storage.getString(kSetting[key]!(toAccountId)) !== undefined) continue;
    const source = storage.getString(kSetting[key]!(fromAccountId));
    if (source !== undefined) storage.set(kSetting[key]!(toAccountId), source);
  }
}

/**
 * Claves de grupo. Van aparte porque `GroupKeyRecord` es `{groupId, key, epoch}`
 * y NO tiene `{id, updatedAt}`: `mergeAccountData` no puede tocarlas.
 *
 * Es lo más caro de perder de todo lo que se fusiona. **Sin la clave, el
 * dispositivo no puede descifrar los sobres de ese grupo**: los gastos siguen
 * llegando por el relay y no se pueden leer. El grupo queda mudo sin un solo
 * mensaje de error.
 *
 * Ante el mismo grupo gana la ÉPOCA MAYOR: al rotar una clave cambia el topic,
 * así que quedarse con la vieja sería quedarse escuchando un buzón que ya nadie
 * usa. Nunca se degrada a una época anterior.
 */
export function mergeGroupKeys(fromAccountId: string, toAccountId: string): void {
  if (fromAccountId === toAccountId) return;
  const storage = createSecureStorage('groupkeys');
  const k = kGroupKeys;

  const leer = (uid: string): { groupId: string; key: string; epoch: number }[] => {
    const raw = storage.getString(k(uid));
    if (!raw) return [];
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v) ? v : [];
    } catch {
      return []; // scope corrupto: no puede tumbar el resto de la fusión
    }
  };

  const origen  = leer(fromAccountId);
  if (origen.length === 0) return;

  const destino = leer(toAccountId);
  const porGrupo = new Map(destino.map(r => [r.groupId, r]));
  for (const rec of origen) {
    const actual = porGrupo.get(rec.groupId);
    if (!actual || rec.epoch > actual.epoch) porGrupo.set(rec.groupId, rec);
  }
  storage.set(k(toAccountId), JSON.stringify([...porGrupo.values()]));
}

/**
 * Contactos: el buzón y las claves públicas de cada persona que escaneamos.
 *
 * Se fusiona por la misma razón que `groupkeys`, y es la que salió de mirar el
 * ciclo de vida completo: **no se puede reconstruir sin volver a escanear el QR
 * de cada contacto en persona.** Una tarjeta que llega por el relay sólo
 * completa huecos, nunca reemplaza una clave (`savePeerFromCard`), así que
 * perder el peer no se arregla solo — la cuenta destino se queda sin poder
 * mandarle la clave de ningún grupo. Declararlo "reconstruible" hubiera sido
 * falso.
 *
 * Y alcanza con los peers: con la lista en la mano, el destino les anuncia SU
 * tarjeta (otro `userId`, otra huella, así que `cardYaEnviada` no la frena) y el
 * canal se rearma solo en los dos sentidos.
 *
 * Semántica: unión por `userId`, **el destino gana campo por campo y el origen
 * sólo completa lo que falte**. Igual que `savePeerFromCard`, y por el mismo
 * motivo: pisar una clave verificada en persona con otra sería degradar la única
 * verificación fuerte que tiene el sistema. Las dos cuentas son la misma
 * persona, así que completar huecos es seguro; reemplazar no.
 *
 * NO se fusionan las otras dos claves del módulo, a propósito:
 *  - `contact_secret_v1` es MI buzón, estable por diseño — adoptar otro
 *    invalidaría los códigos que esa cuenta ya mostró;
 *  - `card_sent_v1` es el acuse de MI tarjeta, y la del destino es otra:
 *    heredarlo no ahorra un envío y podría suprimir uno.
 */
export function mergeContactPeers(fromAccountId: string, toAccountId: string): void {
  if (fromAccountId === toAccountId) return;
  const storage = createSecureStorage('users');
  const k = kContactPeers;

  const leer = (uid: string): Record<string, PeerInfo> => {
    const raw = storage.getString(k(uid));
    if (!raw) return {};
    try {
      const v = JSON.parse(raw);
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, PeerInfo>) : {};
    } catch {
      return {}; // scope corrupto: no puede tumbar el resto de la fusión
    }
  };

  const origen = leer(fromAccountId);
  if (Object.keys(origen).length === 0) return;

  const destino = leer(toAccountId);
  for (const [userId, peer] of Object.entries(origen)) {
    if (!peer?.secret) continue; // un peer sin buzón no sirve para nada
    const previo = destino[userId];
    // T-207: las claves y si están comprobadas van juntas.
    if (!previo || (previo.porComprobar && tieneClaves(peer) && !peer.porComprobar)) destino[userId] = peer;
    else if (!tieneClaves(previo)) destino[userId] = { ...peer, ...previo };
    else if (previo.porComprobar && peer.porComprobar) destino[userId] = candidatas(peer).filter(tieneClaves).reduce(sumarCandidata, previo);
  }
  storage.set(k(toAccountId), JSON.stringify(destino));
}

/**
 * Movimientos personales y presupuesto. Van aparte porque `personalStore` no usa
 * la clave `data_v1` de los demás.
 *
 * Regla `mergePersonalPure` (T-149 · D3 verifier, tope de reloj desde T-171):
 * la misma que usa `personalStore.mergeEntries` — ahora con el mismo tope que
 * `mergeUsersLWW` (`mergeByIdLWW` lo aplica desde adentro), pero sin el
 * defecto que tuvo el reemplazo directo por `mergeUsersLWW` antes de T-149:
 * un `updatedAt` sólo un poco adelantado (dentro de `TOLERANCIA_RELOJ_MS`)
 * sigue ganando normal, no queda invisible tras fusionar.
 */
export function mergePersonal(fromAccountId: string, toAccountId: string, report: MergeReport, now: number): void {
  if (fromAccountId === toAccountId) return;
  const storage = createSecureStorage('personal');

  const sub = mergeAccountData(
    [[storage, 'entries_v1', fusionarPersonalesDeCuenta as unknown as ReglaDeFusion]],
    fromAccountId, toAccountId, now,
  );
  report.counts.personal = sub.counts['entries_v1'] ?? 0;
  if (!sub.sourceWasEmpty) report.sourceWasEmpty = false;

  // El presupuesto es un objeto, no una lista: sólo se adopta si el destino no
  // tiene uno propio (no se pisa un presupuesto que el usuario ya configuró).
  const budgetKey = kPersonalBudget;
  const sourceBudget = storage.getString(budgetKey(fromAccountId));
  const targetBudget = storage.getString(budgetKey(toAccountId));
  if (sourceBudget !== undefined && targetBudget === undefined) {
    storage.set(budgetKey(toAccountId), sourceBudget);
  }
}

/**
 * El perfil (nombre y email de la cuenta) va aparte de los demás stores: no es
 * una lista bajo `data_v1` sino un objeto suelto bajo la ranura del perfil, así que
 * `mergeAccountData` no lo alcanza. Sin esto, enlazar dos cuentas descartaba el
 * nombre que el usuario había editado a mano en la cuenta absorbida.
 *
 * Semántica: gana el perfil DESTINO y el origen sólo completa lo que falte,
 * igual que `mergeProviderUser` — el criterio de siempre es no pisar un dato
 * que el usuario escribió.
 */
export function mergeProfiles(fromAccountId: string, toAccountId: string): void {
  if (fromAccountId === toAccountId) return;

  const storage = createSecureStorage('auth');
  const read = (uid: string): User | null => {
    const raw = storage.getString(kProfile(uid));
    if (!raw) return null;
    try { return JSON.parse(raw) as User; } catch { return null; }
  };

  const source = read(fromAccountId);
  if (!source) return; // nada que aportar

  const target = read(toAccountId);
  const merged = mergeProviderUser(target, {
    id:           toAccountId,
    authProvider: target?.authProvider ?? source.authProvider,
    name:         source.name,
    email:        source.email,
    avatarUrl:    target?.avatarUrl ?? source.avatarUrl,
  });

  storage.set(kProfile(toAccountId), JSON.stringify(merged));
}

/**
 * Llegadas pendientes (T-407). La marca `releer` de un reingreso no se rearma
 * sola: sin esto, quien enlaza antes del reintento no entra hasta que le
 * reenvían la clave.
 *
 * Con anotación en las dos cuentas vale lo que pida cualquiera, y el sello más
 * nuevo: es el último «te sumaron», y una baja posterior a él la sigue
 * anulando (T-394). La anotación no mete a nadie: eso lo decide el roster.
 */
export function mergeLlegadas(fromAccountId: string, toAccountId: string): void {
  if (fromAccountId === toAccountId) return;
  const storage = createSecureStorage('groupkeys');

  const leer = (uid: string): Record<string, Llegada> => {
    try {
      const v = JSON.parse(storage.getString(kLlegadas(uid)) ?? '{}');
      return v && typeof v === 'object' ? v : {};
    } catch {
      return {}; // scope corrupto: no puede tumbar el resto de la fusión
    }
  };

  const origen = Object.entries(leer(fromAccountId));
  if (origen.length === 0) return;

  let propios: { id: string }[] = [];
  try {
    const grupos = RANURAS_FUSION.find(r => r.nombre === 'groups/data_v1')!;
    propios = JSON.parse(grupos.storage().getString(grupos.key(toAccountId)) ?? '[]');
  } catch { /* sin lista: vale lo anotado */ }

  const destino = leer(toAccountId);
  for (const [groupId, o] of origen) {
    const d = destino[groupId];
    // Con copia en la cuenta destino no se borra nada, y se relee: su cursor
    // puede estar pasado del alta.
    const copia = o.copia || Boolean(d?.copia) || propios.some(g => g.id === groupId);
    const sellos = [o.sello, d?.sello].filter(s => s !== undefined);
    destino[groupId] = {
      copia,
      releer: copia,
      avisar: o.avisar || Boolean(d?.avisar),
      abandonada: Boolean(o.abandonada) && (d ? Boolean(d.abandonada) : true),
      sello: sellos.length > 0 ? Math.max(...sellos) : undefined,
      proximo: 0,
      espera: 0,
    };
  }
  storage.set(kLlegadas(toAccountId), JSON.stringify(destino));
}
