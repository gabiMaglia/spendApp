import { createSecureStorage, type SecureId } from '@/src/utils/secureStorage';
import { createStorage, type SimpleStorage } from '@/src/utils/createStorage';
import type { ReglaDeFusion } from '../mergeAccountData';
import { AUTH_KEYS } from '../authKeys';
import { mergeExpensesPure } from '../mergeExpensesPure';
import { mergeRecurringPure } from '../fusionarRecurrentes';
import { mergeGroupsPure } from '../mergeGroupsPure';
import { mergeUsersPure } from '../mergeUsersPure';
import { SETTINGS_BOOLEANAS, SETTINGS_DE_TEXTO } from '../settingsKeys';
import { K_INVITES, K_PENDING, K_USED_JOINS, K_CONTACT_INVITES, K_CONTACT_PENDING } from '../identityStore';
import { K_ENTREGAS } from '../entregasStore';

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
export const MERGEABLE_STORES = [
  ['groups', mergeGroupsPure as unknown as ReglaDeFusion],
  ['expenses', mergeExpensesPure as unknown as ReglaDeFusion],
  ['payments', 'payment'],
  ['users', mergeUsersPure as unknown as ReglaDeFusion],
  ['recurring', mergeRecurringPure as unknown as ReglaDeFusion],
  ['comments', 'comment'],
] as const satisfies readonly (readonly [string, ReglaDeFusion])[];

export const DATA_KEY = 'data_v1';
export const INBOX_MAX = 200;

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
 * 30 días que la purga declara: el usuario cree que después del plazo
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
 * **Es la única forma de armar una clave scopeada en la fusión.** Un test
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
export const SUFIJO = '::u:';


// Las ranuras, en el mismo orden en que la fusión las toca.
for (const [name] of MERGEABLE_STORES) ranura(name, DATA_KEY);
// Sin nombre: `mergePersonal` la lee por su literal. Registrarla la mete en la purga.
ranura('personal', 'entries_v1');
export const kPersonalBudget  = ranura('personal', 'budget_v1');
export const kGroupKeys       = ranura('groupkeys', DATA_KEY);
export const kArchived        = ranura('groups', 'archived_v1');
export const kVistos          = ranura('groups', 'traspasos_vistos_v1');
export const kBloqueados      = ranura('comments', 'bloqueados_v1');
export const kInbox           = ranura('notices', 'inbox_v1');
export const kContactPeers    = ranura('users', 'contact_peers_v1');
export const kProfile         = ranura('auth', AUTH_KEYS.PROFILE);

/**
 * Las identidades viejas de la cuenta (T-048 · D-1). Se declara con `ranura()`
 * como todo lo demás, así la purga de un scope absorbido la alcanza sola.
 * El lado que las LEE es `src/store/identityAlias.ts`.
 */
export const ALIAS_BASE = 'alias_v1';
export const kAlias           = ranura('auth', ALIAS_BASE);
/** T-415: cuáles de esas se enlazaron en este teléfono; las demás las dijo un respaldo. */
export const ALIAS_ENLAZADOS_BASE = 'alias_enlazados_v1';
export const kAliasEnlazados  = ranura('auth', ALIAS_ENLAZADOS_BASE);

/**
 * Grupos que todavía no drenaron su buzón y por lo tanto no pueden publicar
 * (T-089). Se declara con `ranura()` como todo lo demás: así la purga de un
 * scope absorbido y el borrado de cuenta lo alcanzan solos.
 * Quien lo LEE es `src/sync/pendingDrain.ts`.
 */
export const PENDIENTE_DRENAJE_BASE = 'pending_drain_v1';
export const kPendienteDrenaje = ranura('groupkeys', PENDIENTE_DRENAJE_BASE);

/**
 * Cola persistente de publicaciones (T-252): grupos con cambios locales sin
 * publicar, y salidas de grupo sin publicar. Las lee
 * `sync/motor/publicacionPendiente.ts`.
 */
export const PUBLICACION_PENDIENTE_BASE = 'pending_publish_v1';
export const SALIDA_PENDIENTE_BASE = 'pending_exit_v1';
export const kPublicacionPendiente = ranura('groupkeys', PUBLICACION_PENDIENTE_BASE);
export const kSalidaPendiente = ranura('groupkeys', SALIDA_PENDIENTE_BASE);
/** T-393: grupos cuya clave espera a que su estado esté publicado. */
export const ANUNCIO_PENDIENTE_BASE = 'pending_announce_v1';
export const kAnuncioPendiente = ranura('groupkeys', ANUNCIO_PENDIENTE_BASE);

/** T-360: grupos que están por llegar. Las lee `sync/contactos/llegadas.ts`. */
export const LLEGADAS_BASE = 'group_arrivals_v1';
export const kLlegadas = ranura('groupkeys', LLEGADAS_BASE);

/**
 * Invitaciones emitidas y joins aceptados-pendientes (T-098 · SEC L-4). Pasaron
 * a scopearse por cuenta recién en esa ronda; se declaran con `ranura()` como
 * todo lo demás para que la fusión Y la purga las alcancen solas. Las bases
 * son las mismas que usa `src/store/identityStore.ts` — se importan de ahí en
 * vez de repetirlas a mano para que no puedan desincronizarse.
 */
export const kInvites = ranura('groupkeys', K_INVITES);
export const kPending = ranura('groupkeys', K_PENDING);
export const kUsedJoins = ranura('groupkeys', K_USED_JOINS);
export const kEntregas = ranura('groupkeys', K_ENTREGAS);
export const kContactInvites = ranura('groupkeys', K_CONTACT_INVITES);
export const kContactPending = ranura('groupkeys', K_CONTACT_PENDING);

/**
 * Preferencias por cuenta. Las dos listas salen de `settingsKeys`: una clave
 * nueva se fusiona sola. Van separadas porque se leen con getters distintos.
 */
export const SETTINGS_KEYS = Object.values(SETTINGS_BOOLEANAS);
export const SETTINGS_STRING_KEYS = Object.values(SETTINGS_DE_TEXTO);

/**
 * Las preferencias viven EN CLARO (`createStorage`), no en el bucket cifrado:
 * son toggles de baja sensibilidad que se leen sincrónicamente al importar.
 * Igual son por cuenta, así que la purga también tiene que alcanzarlas.
 */
export const kSetting: Record<string, (uid: string) => string> = Object.fromEntries(
  [...SETTINGS_KEYS, ...SETTINGS_STRING_KEYS].map(
    key => [key, ranura('settings', key, { claro: true })],
  ),
);
