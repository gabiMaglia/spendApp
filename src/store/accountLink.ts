import { createSecureStorage, almacenDegradado, type SecureId } from '@/src/utils/secureStorage';
import { bucketsAbiertos, createStorage, type SimpleStorage } from '@/src/utils/createStorage';
import { mergeAccountData, type MergeReport, type ReglaDeFusion, type StoreAFusionar } from './mergeAccountData';
import { syncedNow } from '@/src/utils/syncedClock';
import { AUTH_KEYS } from './authKeys';
import { mergeProviderUser } from '@/src/utils/mergeProviderUser';
import { mergeExpensesPure } from './mergeExpensesPure';
import { mergeRecurringPure } from './fusionarRecurrentes';
import { mergeGroupsPure } from './mergeGroupsPure';
import { mergeUsersPure } from './mergeUsersPure';
import { fusionarPersonalesDeCuenta } from './mergePersonalPure';
import { SETTINGS_BOOLEANAS, SETTINGS_DE_TEXTO } from './settingsKeys';
import { K_INVITES, K_PENDING, K_USED_JOINS, K_CONTACT_INVITES, K_CONTACT_PENDING } from './identityStore';
import { K_ENTREGAS, type Entrega } from './entregasStore';
import { flushScopedWrites } from './userScope';
import type { User } from '@/src/types/models';
import type { GroupInvite } from '@/src/sync/invitaciones/groupInvite';
import type { ContactInvite } from '@/src/sync/contactos/contactInvite';

/**
 * Los stores de datos que se fusionan cuando dos cuentas resultan ser la misma
 * persona. Todos guardan un array de registros con `id` + `updatedAt` bajo la
 * clave `data_v1` namespaceada por cuenta (ver `userScope`).
 *
 * Se declaran acá y no en `mergeAccountData` para que ese módulo quede sin
 * dependencias de stores y se pueda testear aislado.
 */
/**
 * Stores que guardan su lista bajo la clave `data_v1`.
 *
 * `personal` NO está acá: persiste bajo `entries_v1` (+ `budget_v1`), no bajo
 * `data_v1`. Estuvo en esta lista y era peor que no estar — `readList` leía una
 * clave inexistente, devolvía `[]` y reportaba la fusión como exitosa con cero
 * registros, así que los movimientos personales y el presupuesto de la cuenta
 * absorbida desaparecían en silencio. Se fusiona aparte, en `mergePersonal()`.
 */
/**
 * Qué stores fusiona `mergeAccounts` y con qué regla (T-149): la misma que usa
 * su store en el sync — literalmente la misma función cuando el sync hace algo
 * más que el merge desnudo (`groups`, `expenses`, `users`; D1/D2 verifier), y
 * el mismo `CoreKind` cuando el sync de ese store llama a `mergeByIdLevels` sin
 * ningún paso propio alrededor (`payments`, `comments`: pasar el
 * kind ES pasar la misma función, ver `mergeAccountData.ts`).
 */
const MERGEABLE_STORES = [
  ['groups', mergeGroupsPure as unknown as ReglaDeFusion],
  ['expenses', mergeExpensesPure as unknown as ReglaDeFusion],
  ['payments', 'payment'],
  ['users', mergeUsersPure as unknown as ReglaDeFusion],
  ['recurring', mergeRecurringPure as unknown as ReglaDeFusion],
  ['comments', 'comment'],
] as const satisfies readonly (readonly [string, ReglaDeFusion])[];

const DATA_KEY = 'data_v1';
const INBOX_MAX = 200;

// ---------------------------------------------------------------------------
// FUENTE ÚNICA: qué datos toca la fusión, y por lo tanto qué tiene que purgar.
// ---------------------------------------------------------------------------
/**
 * **Una sola lista, y se llena sola.**
 *
 * Antes esto eran DOS listas escritas a mano —lo que `mergeAccounts` copia y lo
 * que `purgeMergedScopes` borra— y se desincronizaron sin que nada fallara: la
 * purga dejaba para siempre las claves de grupo, los archivados, la bandeja, el
 * perfil, las preferencias y los contactos del scope absorbido. No era una fuga
 * entre cuentas (nadie lee ese scope) pero contradecía la política de gracia de
 * 30 días que este mismo archivo declara: el usuario cree que después del plazo
 * no queda nada y quedaba casi todo.
 *
 * El arreglo no podía ser una TERCERA lista. Cada dato que la fusión toca
 * declara su ranura con `ranura()`, que **se auto-registra**: agregar algo
 * nuevo lo mete en la purga sin que nadie se acuerde. Es la misma clase de bug
 * que T-055, y la misma forma de cerrarla.
 */
type Ranura = {
  /** Nombre legible, para diagnóstico y para el guard. */
  nombre: string;
  /** Bucket de storage. */
  bucket: string;
  /** Clave sin scopear. */
  base: string;
  /** El bucket donde vive. Perezoso: los storages se abren en el bootstrap. */
  storage: () => SimpleStorage;
  /** La clave COMPLETA, ya scopeada, de una cuenta. */
  key: (uid: string) => string;
};

const RANURAS: Ranura[] = [];

/** Las ranuras registradas. Sólo lectura — se llena por `ranura()`. */
export const RANURAS_FUSION: readonly Ranura[] = RANURAS;

/**
 * Declara una ranura scopeada por cuenta y devuelve su generador de claves.
 *
 * **Es la única forma de armar una clave scopeada en este archivo.** Un test
 * estático lo exige: si alguien vuelve a armar el sufijo de scope a mano,
 * falla — porque esa es exactamente la manera de agregar algo a la fusión sin
 * que la purga se entere.
 */
function ranura(
  bucket: string, base: string, opts: { claro?: boolean } = {},
): (uid: string) => string {
  const abrir = opts.claro
    ? () => createStorage(bucket)
    : () => createSecureStorage(bucket as SecureId);
  const key = (uid: string) => `${base}${SUFIJO}${uid}`;
  RANURAS.push({ nombre: `${bucket}/${base}`, bucket, base, storage: abrir, key });
  return key;
}

/** El sufijo de scope. Vive acá para que `ranura()` sea el único que lo arma. */
const SUFIJO = '::u:';


// Las ranuras, en el mismo orden en que la fusión las toca.
for (const [name] of MERGEABLE_STORES) ranura(name, DATA_KEY);
const kPersonalEntries = ranura('personal', 'entries_v1');
const kPersonalBudget  = ranura('personal', 'budget_v1');
const kGroupKeys       = ranura('groupkeys', DATA_KEY);
const kArchived        = ranura('groups', 'archived_v1');
const kVistos          = ranura('groups', 'traspasos_vistos_v1');
const kBloqueados      = ranura('comments', 'bloqueados_v1');
const kInbox           = ranura('notices', 'inbox_v1');
const kContactPeers    = ranura('users', 'contact_peers_v1');
const kProfile         = ranura('auth', AUTH_KEYS.PROFILE);

/**
 * Las identidades viejas de la cuenta (T-048 · D-1). Se declara con `ranura()`
 * como todo lo demás, así la purga de un scope absorbido la alcanza sola.
 * El lado que las LEE es `src/store/identityAlias.ts`.
 */
export const ALIAS_BASE = 'alias_v1';
const kAlias           = ranura('auth', ALIAS_BASE);

/**
 * Grupos que todavía no drenaron su buzón y por lo tanto no pueden publicar
 * (T-089). Se declara con `ranura()` como todo lo demás: así la purga de un
 * scope absorbido y el borrado de cuenta lo alcanzan solos.
 * Quien lo LEE es `src/sync/pendingDrain.ts`.
 */
export const PENDIENTE_DRENAJE_BASE = 'pending_drain_v1';
const kPendienteDrenaje = ranura('groupkeys', PENDIENTE_DRENAJE_BASE);

/**
 * Cola persistente de publicaciones (T-252): grupos con cambios locales sin
 * publicar, y salidas de grupo sin publicar. Las lee
 * `sync/motor/publicacionPendiente.ts`.
 */
export const PUBLICACION_PENDIENTE_BASE = 'pending_publish_v1';
export const SALIDA_PENDIENTE_BASE = 'pending_exit_v1';
const kPublicacionPendiente = ranura('groupkeys', PUBLICACION_PENDIENTE_BASE);
const kSalidaPendiente = ranura('groupkeys', SALIDA_PENDIENTE_BASE);

/**
 * Invitaciones emitidas y joins aceptados-pendientes (T-098 · SEC L-4). Pasaron
 * a scopearse por cuenta recién en esa ronda; se declaran con `ranura()` como
 * todo lo demás para que la fusión Y la purga las alcancen solas. Las bases
 * son las mismas que usa `src/store/identityStore.ts` — se importan de ahí en
 * vez de repetirlas a mano para que no puedan desincronizarse.
 */
const kInvites = ranura('groupkeys', K_INVITES);
const kPending = ranura('groupkeys', K_PENDING);
const kUsedJoins = ranura('groupkeys', K_USED_JOINS);
const kEntregas = ranura('groupkeys', K_ENTREGAS);
const kContactInvites = ranura('groupkeys', K_CONTACT_INVITES);
const kContactPending = ranura('groupkeys', K_CONTACT_PENDING);

/**
 * Fusiona TODOS los datos de `fromAccountId` dentro de `toAccountId`.
 * Cada store se fusiona con SU regla — la misma función que usa al
 * sincronizar, no un LWW genérico (T-149) — y no borra el origen.
 */
export function mergeAccounts(fromAccountId: string, toAccountId: string): MergeReport {
  // T-156 (bloqueante QA): esta función y todo lo que llama de acá para
  // abajo (`mergeAccountData`, `mergePersonal`, `mergeNotices`, ninguna
  // exportada aparte de ésta) leen MMKV crudo con `storage.getString`. Una
  // escritura reciente todavía en el debounce de `writeScopedLazy` no está en
  // disco — sin vaciarla ACÁ, antes de leer nada, un link que ocurre a menos
  // de 300ms de un `addExpense`/`addEntry` la deja invisible en la cuenta
  // destino.
  flushScopedWrites();

  const now = syncedNow();
  const stores: StoreAFusionar[] = MERGEABLE_STORES.map(
    ([name, regla]) => [createSecureStorage(name), DATA_KEY, regla],
  );
  const report = mergeAccountData(stores, fromAccountId, toAccountId, now);
  mergePersonal(fromAccountId, toAccountId, report, now);
  mergeGroupKeys(fromAccountId, toAccountId);
  mergeArchived(fromAccountId, toAccountId);
  mergePendingDrain(fromAccountId, toAccountId, kVistos, 'groups'); // T-335
  mergeBloqueos(fromAccountId, toAccountId);
  mergeNotices(fromAccountId, toAccountId);
  mergeProfiles(fromAccountId, toAccountId);
  mergeSettings(fromAccountId, toAccountId);
  mergeContactPeers(fromAccountId, toAccountId);
  mergeAlias(fromAccountId, toAccountId);
  mergePendingDrain(fromAccountId, toAccountId);
  mergePendingDrain(fromAccountId, toAccountId, kPublicacionPendiente); // T-252
  mergePendingDrain(fromAccountId, toAccountId, kSalidaPendiente); // T-252
  mergeInvites(fromAccountId, toAccountId);
  mergePendingJoins(fromAccountId, toAccountId);
  mergeInviteList<GroupInvite>(kUsedJoins, fromAccountId, toAccountId);
  mergeInviteList<Entrega>(kEntregas, fromAccountId, toAccountId, () => true); // T-356: no vencen
  mergeContactInvites(fromAccountId, toAccountId);
  mergePendingContactClaims(fromAccountId, toAccountId);
  recordMerge(fromAccountId);
  return report;
}

/**
 * **El id viejo pasa a ser un alias del nuevo** (T-048 · D-1).
 *
 * Es la única línea de esta fusión que no copia datos: anota que las dos
 * identidades son la misma persona, para que los registros que quedaron
 * escritos a nombre de la vieja —que son TODOS los de la cuenta absorbida, y no
 * se reescriben nunca (D-6)— sigan siendo suyos al leerlos.
 *
 * Va acá, adentro de `mergeAccounts`, y no en el llamador: fusionar sin dejar el
 * alias es exactamente el defecto de T-048, y hay tres caminos que fusionan
 * (`linked`, `confirm` con directorio y `confirm` degradado). Escribirlo en el
 * único punto por el que pasan los tres es lo que hace que no se pueda olvidar.
 *
 * **Es transitivo**: se heredan también los alias del origen, así que A→B y
 * después B→C deja `alias(C) = {A, B}`. Sin esa unión, la primera identidad se
 * perdería en la segunda fusión y sus grupos volverían a desaparecer.
 *
 * Se escribe bajo el scope DESTINO, que es el que sobrevive: el del origen se
 * purga a los 30 días.
 */
function mergeAlias(fromAccountId: string, toAccountId: string): void {
  if (fromAccountId === toAccountId) return;
  const storage = createSecureStorage('auth');

  const leer = (uid: string): string[] => {
    const raw = storage.getString(kAlias(uid));
    if (!raw) return [];
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return []; // dato corrupto: se degrada a "sin alias", nunca a uno inventado
    }
  };

  const set = new Set([...leer(toAccountId), ...leer(fromAccountId), fromAccountId]);
  set.delete(toAccountId); // una cuenta no es alias de sí misma
  storage.set(kAlias(toAccountId), JSON.stringify([...set]));
}

/**
 * **Las marcas de «este grupo todavía no drenó» se UNEN** (T-089).
 *
 * La unión es el lado seguro y por eso no se piensa dos veces: heredar una marca
 * de más cuesta un drenaje que quizá no hacía falta; perder una cuesta que la
 * cuenta destino publique el estado de un grupo que acaba de heredar sin haber
 * leído su buzón — que es exactamente el defecto que T-089 cierra.
 *
 * Va aparte de `mergeAccountData` por lo mismo que los archivados: es un
 * `string[]` bajo su propia clave, no una lista de registros con `updatedAt`.
 */
function mergePendingDrain(
  fromAccountId: string, toAccountId: string,
  clave: (uid: string) => string = kPendienteDrenaje,
  bucket: SecureId = 'groupkeys',
): void {
  if (fromAccountId === toAccountId) return;
  const storage = createSecureStorage(bucket);

  const leer = (uid: string): string[] => {
    const raw = storage.getString(clave(uid));
    if (!raw) return [];
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  };

  const origen = leer(fromAccountId);
  if (origen.length === 0) return;
  storage.set(
    clave(toAccountId),
    JSON.stringify([...new Set([...leer(toAccountId), ...origen])]),
  );
}

/**
 * Invitaciones y joins pendientes de la cuenta absorbida (T-098 · SEC L-4,
 * ronda 2). Excluirlas de la fusión dejaba huérfano cualquier ingreso en
 * curso: el reclamo de una invitación que emitió `fromAccountId` deja de poder
 * abrirse (nadie vuelve a leer `invites_v1` bajo ese scope), y un join que
 * aceptó pero todavía no completó nunca termina.
 *
 * Unión por `token` (id natural de una invitación) — el destino gana si el
 * mismo token está en los dos lados, que en la práctica no debería pasar
 * salvo coincidencia. Las vencidas se descartan de los dos lados, igual que
 * hace `identityStore.ts` al guardar: no tiene sentido heredar una invitación
 * muerta.
 */
function mergeInviteList<T extends { token: string; expiresAt: number }>(
  key: (uid: string) => string, fromAccountId: string, toAccountId: string,
  vive: (i: T) => boolean = i => i.expiresAt > Date.now(),
): void {
  if (fromAccountId === toAccountId) return;
  const storage = createSecureStorage('groupkeys');

  const leer = (uid: string): T[] => {
    const raw = storage.getString(key(uid));
    if (!raw) return [];
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v)
        ? (v as T[]).filter(i => i && typeof i.token === 'string' && vive(i))
        : [];
    } catch {
      return [];
    }
  };

  const origen = leer(fromAccountId);
  if (origen.length === 0) return;
  const porToken = new Map(leer(toAccountId).map(i => [i.token, i]));
  for (const inv of origen) if (!porToken.has(inv.token)) porToken.set(inv.token, inv);
  storage.set(key(toAccountId), JSON.stringify([...porToken.values()]));
}

function mergeInvites(fromAccountId: string, toAccountId: string): void {
  mergeInviteList<GroupInvite>(kInvites, fromAccountId, toAccountId);
}

function mergePendingJoins(fromAccountId: string, toAccountId: string): void {
  mergeInviteList<GroupInvite>(kPending, fromAccountId, toAccountId);
}

function mergeContactInvites(fromAccountId: string, toAccountId: string): void {
  mergeInviteList<ContactInvite>(kContactInvites, fromAccountId, toAccountId);
}

function mergePendingContactClaims(fromAccountId: string, toAccountId: string): void {
  mergeInviteList<ContactInvite>(kContactPending, fromAccountId, toAccountId);
}

/**
 * Los scopes fusionados NO se borran en el momento: si la fusión sale mal, los
 * datos originales siguen ahí y se puede volver atrás. Pero sin límite eso deja
 * una copia completa acumulada por cada enlace, para siempre.
 *
 * Política: se anota la fecha del enlace y el scope se purga recién pasado el
 * período de gracia, en un arranque posterior de la app. Suficiente para
 * recuperar datos si algo salió mal, y acotado en el tiempo.
 */
const MERGED_LOG = 'acct::merged_scopes';
export const MERGE_GRACE_DAYS = 30;

type MergedEntry = { scope: string; at: number };

function readMergeLog(): MergedEntry[] {
  const raw = createSecureStorage('auth').getString(MERGED_LOG);
  if (!raw) return [];
  try { return JSON.parse(raw) as MergedEntry[]; } catch { return []; }
}

function writeMergeLog(entries: MergedEntry[]): void {
  createSecureStorage('auth').set(MERGED_LOG, JSON.stringify(entries));
}

function recordMerge(scope: string, now: number = Date.now()): void {
  const log = readMergeLog().filter(e => e.scope !== scope);
  log.push({ scope, at: now });
  writeMergeLog(log);
}

/**
 * La cuenta activa, leída del storage y NO de `authStore`.
 *
 * Importar el store desde acá cerraría un ciclo (`authStore` → `accountLink`).
 * Además esto corre en el arranque, antes de que el store esté hidratado.
 */
function scopeActivo(): string | null {
  try {
    const raw = createSecureStorage('auth').getString(AUTH_KEYS.USER);
    return raw ? (JSON.parse(raw) as { id?: string }).id ?? null : null;
  } catch {
    return null; // dato corrupto: no se purga nada, que es el lado seguro
  }
}

/**
 * Saca del log de fusiones las entradas de un scope (T-074 §3.2·C).
 *
 * `acct::merged_scopes` es una lista **sin scope**: si la cuenta se borra sin
 * limpiarla, queda una entrada apuntando para siempre a datos que ya no están.
 */
export function olvidarFusionesDe(scope: string): void {
  writeMergeLog(readMergeLog().filter(e => e.scope !== scope));
}

/**
 * Borra TODO lo de una cuenta de todos los buckets.
 *
 * Se extrajo de `purgeMergedScopes` para que el borrado de cuenta (T-074) use
 * **esta misma** función y no una copia: dos barridos separados es exactamente
 * cómo la fusión y la purga se desincronizaron en T-057.
 */
export function barrerScope(scope: string): void {
  const sufijo = `${SUFIJO}${scope}`;
  for (const bucket of bucketsAbiertos().values()) {
    for (const key of bucket.getAllKeys()) {
      if (key.endsWith(sufijo)) bucket.delete(key);
    }
  }

  // Las ranuras igual, por si un bucket todavía no se abrió en este arranque:
  // un módulo con import perezoso no está registrado hasta que alguien lo
  // toca, y la purga corre temprano.
  for (const r of RANURAS) r.storage().delete(r.key(scope));
}

/**
 * Borra los datos de los scopes fusionados hace más de `MERGE_GRACE_DAYS`.
 * Se llama en el arranque; devuelve los scopes purgados.
 */
export function purgeMergedScopes(now: number = Date.now()): string[] {
  const graceMs = MERGE_GRACE_DAYS * 24 * 60 * 60 * 1000;
  // Con un bucket en memoria se olvidaría el scope sin haberlo barrido (T-367).
  if (almacenDegradado()) return [];
  const log = readMergeLog();
  const expired = log.filter(e => now - e.at >= graceMs);
  if (expired.length === 0) return [];

  /**
   * **Nunca se purga el scope en el que estamos parados.**
   *
   * No debería poder pasar —al fusionar, el índice de identidad reapunta el
   * proveedor a la cuenta destino— pero `confirmLink` puede dejar una entrada
   * vieja apuntando al scope absorbido, y ahí sí se entra con esa sesión. Como
   * borrar es irreversible, el caso raro se resuelve NO borrando: la entrada
   * del log se queda y se reintenta en el próximo arranque.
   */
  const activo = scopeActivo();
  // Ni el invitado al que «Continuar sin cuenta» vuelve: un respaldo pudo
  // traerlo de nuevo después de sumado (T-368).
  const invitado = createSecureStorage('auth').getString(AUTH_KEYS.GUEST_PENDING);
  const aPurgar = expired.filter(e => e.scope !== activo && e.scope !== invitado);
  if (aPurgar.length === 0) return [];

  for (const { scope } of aPurgar) {
    /**
     * **Se BARRE, no se enumera** (T-060).
     *
     * Antes esto recorría `RANURAS`, o sea lo que la FUSIÓN copia. Y «excluido
     * de fusionarse» no es «excluido de borrarse»: las nueve entradas de
     * `EXCLUIDOS_FUSION` son datos scopeados por cuenta que la fusión no hereda
     * a propósito, y que la purga tampoco tocaba — quedaban para siempre,
     * contra la política de gracia de 30 días que este archivo declara.
     *
     * El arreglo no podía ser una lista más. Es la TERCERA vez que la misma
     * clase de bug aparece: T-055 (un guard que sólo miraba `src/store`),
     * T-057 (fusión y purga desincronizadas) y ésta. Las tres eran una lista
     * que alguien tenía que acordarse de actualizar.
     *
     * Barrer el sufijo de la cuenta en cada bucket abierto no depende de que
     * nadie se acuerde de nada: si una clave lleva el scope, se va. El registro
     * de buckets también se llena solo (`bucketsAbiertos`).
     */
    barrerScope(scope);
  }

  const purgados = new Set(aPurgar.map(e => e.scope));
  writeMergeLog(log.filter(e => now - e.at < graceMs || !purgados.has(e.scope)));
  return aPurgar.map(e => e.scope);
}

/**
 * Preferencias por cuenta. Las dos listas salen de `settingsKeys`: una clave
 * nueva se fusiona sola. Van separadas porque se leen con getters distintos.
 */
const SETTINGS_KEYS = Object.values(SETTINGS_BOOLEANAS);
const SETTINGS_STRING_KEYS = Object.values(SETTINGS_DE_TEXTO);

/**
 * Las preferencias viven EN CLARO (`createStorage`), no en el bucket cifrado:
 * son toggles de baja sensibilidad que se leen sincrónicamente al importar.
 * Igual son por cuenta, así que la purga también tiene que alcanzarlas.
 */
const kSetting: Record<string, (uid: string) => string> = Object.fromEntries(
  [...SETTINGS_KEYS, ...SETTINGS_STRING_KEYS].map(
    key => [key, ranura('settings', key, { claro: true })],
  ),
);

/**
 * Las preferencias son booleanos sueltos, no una lista, así que tampoco pasan
 * por `mergeAccountData`. Sin esto los toggles volvían al default al enlazar.
 * Gana el destino: sólo se adopta la preferencia del origen si el destino nunca
 * la configuró (no se pisa una elección explícita del usuario).
 */
function mergeSettings(fromAccountId: string, toAccountId: string): void {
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
function mergeGroupKeys(fromAccountId: string, toAccountId: string): void {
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
 * Grupos archivados. Viven en el bucket `groups` pero bajo `archived_v1`, y el
 * merge de listas sólo mira `data_v1` — por eso se perdían.
 *
 * Es una UNIÓN: las dos cuentas son la misma persona, y si guardó un grupo en
 * cualquiera de sus identidades quiso guardarlo. Perder el archivado le hace
 * reaparecer grupos que ya había ordenado.
 */
function mergeArchived(fromAccountId: string, toAccountId: string): void {
  if (fromAccountId === toAccountId) return;
  const storage = createSecureStorage('groups');
  const k = kArchived;

  const leer = (uid: string): string[] => {
    const raw = storage.getString(k(uid));
    if (!raw) return [];
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  };

  const origen = leer(fromAccountId);
  if (origen.length === 0) return;
  storage.set(k(toAccountId), JSON.stringify([...new Set([...leer(toAccountId), ...origen])]));
}

/**
 * Personas bloqueadas (T-235). Misma forma y mismo criterio que los archivados:
 * UNIÓN — las dos cuentas son la misma persona, y si bloqueó a alguien en
 * cualquiera de sus identidades no quiere volver a verlo.
 */
function mergeBloqueos(fromAccountId: string, toAccountId: string): void {
  if (fromAccountId === toAccountId) return;
  const storage = createSecureStorage('comments');
  const k = kBloqueados;

  const leer = (uid: string): string[] => {
    const raw = storage.getString(k(uid));
    if (!raw) return [];
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  };

  const origen = leer(fromAccountId);
  if (origen.length === 0) return;
  storage.set(k(toAccountId), JSON.stringify([...new Set([...leer(toAccountId), ...origen])]));
}

/**
 * Bandeja de avisos.
 *
 * Va aparte porque no tiene `updatedAt` —el acuse es local y no sincroniza— así
 * que `mergeAccountData`, que resuelve por LWW, no aplica.
 *
 * Decisión del PO (2026-08-30): **todo se fusiona al enlazar cuentas.** Las dos
 * identidades son la misma persona; lo que pasó bajo una le pasó a ella.
 *
 * Se une por `id` y **el acuse gana si existe en cualquiera de las dos**: un
 * aviso ya leído no puede volver a aparecer sin leer, porque haría subir el
 * badge por algo que la persona ya miró. Se ordena por fecha y se recorta al
 * mismo tope que el store, descartando lo más viejo.
 */
function mergeNotices(fromAccountId: string, toAccountId: string): void {
  if (fromAccountId === toAccountId) return;
  const storage = createSecureStorage('notices');
  const k = kInbox;

  type Item = { id: string; createdAt: number; readAt: number | null };
  const leer = (uid: string): Item[] => {
    const raw = storage.getString(k(uid));
    if (!raw) return [];
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  };

  const origen = leer(fromAccountId);
  if (origen.length === 0) return;

  const porId = new Map<string, Item>();
  for (const it of [...leer(toAccountId), ...origen]) {
    const previo = porId.get(it.id);
    if (!previo) { porId.set(it.id, it); continue; }
    // El acuse gana sobre el no-acuse, venga de la cuenta que venga.
    porId.set(it.id, { ...previo, readAt: previo.readAt ?? it.readAt });
  }

  const items = [...porId.values()]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, INBOX_MAX);
  storage.set(k(toAccountId), JSON.stringify(items));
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
function mergeContactPeers(fromAccountId: string, toAccountId: string): void {
  if (fromAccountId === toAccountId) return;
  const storage = createSecureStorage('users');
  const k = kContactPeers;

  type PeerInfo = { secret: string; wrapPublicKey?: string; identityPublicKey?: string };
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
    destino[userId] = {
      secret:            previo?.secret            ?? peer.secret,
      wrapPublicKey:     previo?.wrapPublicKey     ?? peer.wrapPublicKey,
      identityPublicKey: previo?.identityPublicKey ?? peer.identityPublicKey,
    };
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
function mergePersonal(fromAccountId: string, toAccountId: string, report: MergeReport, now: number): void {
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
function mergeProfiles(fromAccountId: string, toAccountId: string): void {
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
 * Qué hace la fusión con CADA módulo que persiste scopeado por cuenta.
 *
 * Existe porque la lista se enumeraba a mano y se desincronizaba del código:
 * `personal` desapareció en silencio una vez, y `groupkeys` y los archivados
 * otra (T-047). El guard `accountCoverage.test.ts` compara esta tabla (y la de
 * exclusiones) contra lo que de verdad existe en `src/`, recursivo, y falla si
 * aparece un módulo nuevo sin declarar.
 *
 * Las claves son la ruta desde `src/` sin extensión, no el nombre del archivo:
 * el escaneo dejó de ser de un solo directorio (T-055) y dos módulos con el
 * mismo basename en carpetas distintas compartirían declaración sin que se note.
 */
export const COBERTURA_FUSION: Record<string, string> = {
  'store/groupStore':     'fusionado (MERGEABLE_STORES · groups/data_v1 · regla: mergeGroupsPure, la misma función que mergeGroups — por niveles + roster derivado)',
  'store/expenseStore':   'fusionado (MERGEABLE_STORES · expenses/data_v1 · regla: mergeExpensesPure, la misma función que mergeExpenses — por niveles + recibo preservado)',
  'store/paymentStore':   'fusionado (MERGEABLE_STORES · payments/data_v1 · regla: por niveles, mergeByIdLevels desnudo — igual que mergePayments)',
  'store/userStore':      'fusionado (MERGEABLE_STORES · users/data_v1 · regla: mergeUsersPure, la misma función que mergeUsers — LWW con tope + avatar preservado)',
  'store/recurringStore': 'fusionado (MERGEABLE_STORES · recurring/data_v1 · regla: mergeRecurringPure, la misma que mergeRecurring — por niveles + la baja gana (T-312))',
  'store/commentStore':   'fusionado (MERGEABLE_STORES · comments/data_v1 · regla: por niveles, mergeByIdLevels desnudo — igual que mergeComments)',
  'store/personalStore':  'aparte · mergePersonal (usa entries_v1 + budget_v1, no data_v1; regla: mergePersonalPure, la misma función que mergeEntries — LWW con tope de reloj, T-171)',
  'store/groupKeyStore':  'aparte · mergeGroupKeys (es {groupId,key,epoch}, sin id/updatedAt; gana la época mayor)',
  'store/archiveStore':   'aparte · mergeArchived (string[] bajo archived_v1, en el bucket groups; unión)',
  'store/bloqueoStore':   'aparte · mergeBloqueos (string[] bajo bloqueados_v1, en el bucket comments; unión — T-235)',
  'store/settingsStore':  'aparte · mergeSettings (preferencias, no datos)',
  'store/noticeInboxStore': 'aparte · mergeNotices (union por id; el acuse gana sobre el no-acuse). Decision del PO 2026-08-30: TODO se fusiona al enlazar cuentas.',
  'store/identityAlias':  'aparte · mergeAlias (alias_v1: unión de los alias del origen MÁS el id del origen, bajo el scope destino). Es lo que hace el alias transitivo A→B→C; sin la unión, la primera identidad se pierde en la segunda fusión.',
  'sync/motor/pendingDrain': 'aparte · mergePendingDrain (pending_drain_v1: UNIÓN de las marcas de las dos cuentas). Unir es el lado seguro: heredar una marca de más cuesta un drenaje; perder una deja publicar un grupo heredado sin leer su buzón, que es el defecto de T-089. (T-206-A: mudanza)',
  'sync/motor/publicacionPendiente': 'aparte · mergePendingDrain con otra clave (pending_publish_v1 y pending_exit_v1: UNIÓN). Unir es el lado seguro: una marca de más cuesta una publicación redundante; perder una deja un cambio local sin publicar para siempre. (T-252)',
  'sync/contactos/contactPeers': 'aparte · mergeContactPeers (contact_peers_v1: unión por userId, el destino gana campo por campo). El secreto propio y el acuse de tarjeta NO se fusionan — ver el docblock de mergeContactPeers. (T-206-A: mudanza)',
  'store/entregasStore':  'aparte · mergeInviteList sin vencimiento (entregas_v1: unión por token; la clave pendiente y la wrap ya vista siguen a la persona — T-356)',
  'store/identityStore':  'aparte · mergeInvites/mergePendingJoins/mergeContactInvites/mergePendingContactClaims (invites_v1/pending_joins_v1/used_joins_v1/contact_invites_v1/contact_pending_claims_v1: unión por token, vencidas descartadas de los dos lados). Las privadas (identity_v1/owner_secret_v1/wrapkeys_v1) siguen siendo del APARATO y no pasan por writeScoped ni por ranura().',
};

/**
 * Lo que se persiste scopeado por cuenta y **a propósito no se fusiona**, cada
 * uno con su razón.
 *
 * Va en una tabla aparte y no como una nota más en `COBERTURA_FUSION` porque
 * una exclusión es la decisión peligrosa de las dos: es la que hace callar al
 * guard. Diluida entre las coberturas se lee igual que un "listo"; acá, junta
 * con las otras, se audita de un vistazo.
 *
 * El guard sólo puede exigir que la razón esté ESCRITA. Que sea cierta lo tiene
 * que haber verificado quien la escribió — para eso cada una dice cómo se
 * recupera el dato si se pierde.
 */
export const EXCLUIDOS_FUSION: Record<string, string> = {
  'store/userScope':
    'No es data: es el mecanismo de scoping. `writeScoped` está acá porque este módulo lo DEFINE, no porque guarde algo propio.',
  'sync/contactos/contactChannel':
    'contact_secret_v1 es MI buzón de contacto, estable por diseño (T-192: separado de contact_peers_v1/card_sent_v1, que sí se fusionan — ver sync/contactos/contactPeers). Adoptar el secreto de la cuenta origen invalidaría los códigos QR que esa cuenta ya mostró en persona; cada cuenta conserva el propio. (T-206-A: mudanza)',
  'sync/contactos/llegadas':
    'group_arrivals_v1: reintentos de grupos que están por llegar (T-360). Se rearman solos desde las claves sin grupo, que sí se fusionan; la purga y el borrado de cuenta la barren por sufijo.',
  'sync/contactos/buzonesViejos':
    'contact_secrets_viejos_v1: se arma solo, al leerlo, desde los scopes de mis identidades viejas (T-353). Fusionarlo sería copiarlo dos veces; la purga y el borrado de cuenta lo barren por sufijo.',
  'store/misPerfilesViejos':
    'perfiles_viejos_v1: qué grupos ya revisé y qué vi llegar de mis perfiles (T-338). Sin heredarlo, cada grupo se revisa una vez más, que es lo que hace falta tras enlazar.',
  'services/archivarTraspasados':
    'Marca one-shot "ya publiqué la marca de este traspaso" (T-311), no data del usuario. Perderla al fusionar sólo hace que se publique una vez más.',
  'services/recurrentesDelTraspaso':
    'Diario de un traspaso en curso (T-352): se vacía al terminar y, si la app se cortó, se completa al rehidratar la cuenta que lo escribió. No es data del usuario.',
  'services/runMigrateReplicated':
    'Marca one-shot "esta cuenta ya migró sus réplicas" (ADR-006), no data del usuario. Fusionarla no aplica y heredarla no haría falta: todo scope que existe en este device llegó ahí por un `rehydrateForActiveUser`, y ése corre la migración. La cuenta origen ya migró lo suyo antes de que se fusione.',
  'sync/confianza/authorHealth':
    'Medición de la fase B de ADR-004: cuántos sobres verificaron y cuáles no. Diagnóstico, no data del usuario — el único consumidor es la pantalla DEV `app/debug/identity.tsx`, no gatea ni bloquea nada. Se vuelve a acumular con el uso; sumar los contadores de dos cuentas mezclaría observaciones sobre pares distintos. (T-206-A: mudanza)',
  'sync/confianza/verdictCache':
    'Caché de veredictos de firma ya calculados (T-041). Reconstruible verificando de nuevo: lo único que cuesta perderla es CPU en la próxima bajada, y los registros vuelven a viajar enteros en cada sobre. (T-206-A: mudanza)',
  'sync/confianza/authorKeysCache':
    'Caché de las públicas que el directorio ya devolvió (T-041). Reconstruible: se vuelve a consultar el directorio, que es la fuente de verdad. No contiene nada que el directorio no pueda volver a dar. Storage salió de authorKeys.ts a este archivo en T-192. (T-206-A: mudanza)',
  'sync/confianza/ratchet':
    'Trinquete "a este autor ya le vimos firmar" (T-041). Hoy NO bloquea nada — decisión R1 del PO: se marca, no se rechaza; su único consumidor es el denominador de la medición en recordHealth. Se retraba solo con la primera firma válida que llegue. OJO: el día que el trinquete pase a gatillar rechazo, esta exclusión deja de ser válida y tiene que moverse a la cobertura. (T-206-A: mudanza)',
  'sync/avisos/syncDownNotices':
    'Acuse local "a este grupo ya le avisé que dejó de sincronizar", para no repetir el aviso en cada intento de publicación. Mismo caso que `card_sent_v1`: es el registro de algo que YA se le dijo a esta persona en este teléfono, no data suya. Si se pierde, el peor efecto es un aviso repetido; heredar el de otra cuenta sería peor — suprimiría el primer aviso de una caída que la cuenta destino todavía no vio. (T-206-A: mudanza)',
  'services/noticeDedupe':
    'Dedupe persistido de avisos por reintento (T-172, ítem 6: `group_invite_full`, `join_claim_stalled`). Mismo caso que `syncDownNotices` — es el registro de "esto YA se avisó", no data del usuario. Perderlo repite un aviso a lo sumo una vez; heredar el de otra cuenta sería peor — suprimiría el primer aviso de un reclamo que la cuenta destino todavía no vio.',
  'sync/confianza/recordHealthStore':
    'Medición de T-041: cuántos registros verificaron, fallaron o no eran verificables. Mismo caso que authorHealth — diagnóstico para decidir si se enciende el rechazo, no data del usuario, y se reacumula con el uso. Storage y estado salieron de recordHealth.ts a este archivo en T-192. (T-206-A: mudanza)',
  'sync/invitaciones/groupKeyOffers':
    'Ofertas de clave de grupo por remitente (T-136, ADR-013): el estado de una decisión pendiente de ESTE teléfono. Heredar las de otra cuenta mezclaría conflictos ajenos. Perderlas es el lado seguro: sin oferta adoptada, claveLocalVinoDeContacto da false y ninguna clave queda elegible (S3-A1 sigue cerrado); un conflicto real vuelve a registrarse con el reenvío de cada arranque (relayEngine.reenviarClavesDeGrupo). (T-206-A: mudanza)',
  'sync/motor/cursor':
    'Hasta dónde leyó cada cuenta cada buzón (T-315). Posición de lectura, no data del usuario: sin ella se relee desde cero (idempotente). Heredar la de otra cuenta es el defecto que cierra T-315.',
  'sync/adaptadores/hushsplit/almacen':
    'Puerto `almacen` (T-191) que el núcleo de rebanadas usa para el ledger de "qué cubo publiqué con qué digest" y "qué rebanada apliqué" (`sliceLedger`/`appliedSlices`, Tasks 2-3). Es exactamente el mismo tipo de dato que `sliceRenewal.ts` (no scopeado) ya guarda para las fotos: un caché de "¿ya lo mandé/apliqué?". Perderlo es el camino explícito del alta (spec §2.2, §7 C5): sin ledger se republica el campo entero una vez, y sin `appliedSlices` un manifiesto que declara más de lo aplicado dispara como mucho UNA relectura acotada (C6). Heredar el de otra cuenta sería activamente peor — declararía cubos de OTRO grupo/dispositivo como ya publicados o ya aplicados. (T-206-A: mudanza)',
};

export { MERGEABLE_STORES };
