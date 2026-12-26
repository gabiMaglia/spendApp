import { useAuthStore, forgetAccount } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { barrerScope, olvidarFusionesDe } from '@/src/store/accountLink';
import { purgeUser } from '@/src/store/tierStore';
import { readJournal, writeJournal, clearJournal, type DeleteJournal } from '@/src/store/deleteJournal';
import { signOutOfDirectory } from '@/src/sync/sesion/directoryAuth';
import { destruirIdentidadDelAparato } from '@/src/store/identityStore';
import { discardScopedWrites, congelarScope, liberarScope } from '@/src/store/userScope';
import { clearErrors, recordError } from './errorLog';
import { anonymizeSelf } from './anonymizeSelf';
import { topicsDeLaCuenta } from './deleteTopics';
import { gruposParaSalir } from './salidasAlBorrar';
import { estadosFinales } from './estadoFinalDeBorrado';
import { cerrarEnvios, abrirEnvios, esperarEnviosEnVuelo } from '@/src/sync/adaptadores/supabase/compuerta';
import { topicsPublicadosPor, olvidarTopicsPublicados } from '@/src/sync/adaptadores/supabase/topicsPublicados';
import { vaciarCola } from '@/src/sync/motor/relayQueue';
import { deviceId } from '@/src/sync/motor/cursor';
import { esYo } from '@/src/store/identityAlias';
import {
  purgar, purgaEnCurso, cancelar, completarEnServidor, borrarCuentaSiToca, bajaDePushAntesDeBorrar, conTimeout, terminado, guardar,
} from './deleteAccountRed';
import { uidDeQuienBorra, uidGuardado, entroDeNuevo, duenioDeLaSesion } from './sesionDelBorrado';

/**
 * Borrado de cuenta (T-074). Requisito duro de las dos tiendas.
 *
 * **Lo que hace que esto sea difícil no es qué borrar: es el ORDEN**, y que el
 * orden se pueda interrumpir. Dos restricciones lo gobiernan, y las dos vienen
 * de que la prenda del buzón vive en el aparato (ADR-009):
 *
 *  1. **Los topics se derivan ANTES de borrar**, porque salen de claves que el
 *     borrado destruye. Por lo mismo, el estado final que se publica tras la
 *     purga se sella antes y viaja en el diario (T-314).
 *  2. **La prenda se destruye DESPUÉS de purgar el buzón, nunca antes.** Al
 *     revés no hay vuelta atrás: sin la prenda, esos sobres sólo los levanta el
 *     TTL de 30 días. Ya pasó una vez con `wipeAllAccounts()`.
 *
 * Y una regla de producto que las tiendas tampoco negocian: **el borrado local
 * procede aunque no haya red.** Un borrado que se cuelga esperando internet no
 * es un borrado. Lo que quede sin purgar queda anotado en el diario y se
 * reintenta al arrancar.
 */

/** Lo que la pantalla espera por el uid cuando no había sesión guardada. */
const ESPERA_UID_MS = 3_000;

/** Presupuesto de red de la fase 2. Se agota y se sigue borrando igual. */
export const TIMEOUT_PURGA_MS = 10_000;

/** Tope de un reintento: un pedido colgado no deja la compuerta cerrada. */
export const TIMEOUT_REANUDAR_MS = 30_000;

export type DeleteProgress = { fase: 'preparando' | 'purgando' | 'borrando' };

export type DeleteOutcome = {
  ok: true;
  topicsPurgados: number;
  /** > 0 ⇒ quedó buzón sin purgar; se reintenta al arrancar. */
  topicsPendientes: number;
  prendaDestruida: boolean;
  /** `true` si falta algo del servidor (buzón o cuenta): se reintenta solo. */
  pendiente: boolean;
  /** Lo que hay que decirle a la persona: nunca se descarta en silencio. */
  aviso?: 'cancelado' | 'abandonado';
};

const SIN_CUENTA: DeleteOutcome = {
  ok: true, topicsPurgados: 0, topicsPendientes: 0, prendaDestruida: false, pendiente: false,
};

type Opciones = {
  onProgress?: (p: DeleteProgress) => void;
  timeoutMs?: number;
  /** El nombre anónimo que ven los peers. Lo traduce quien llama. */
  nombreAnonimo?: string;
};

/**
 * Borra la cuenta activa.
 *
 * **No lanza nunca**: un borrado que tira a mitad de camino deja al usuario sin
 * app y sin cuenta, y sin forma de reintentar.
 */
export async function deleteAccount(opts: Opciones = {}): Promise<DeleteOutcome> {
  const aviso = (fase: DeleteProgress['fase']) => {
    try { opts.onProgress?.({ fase }); } catch { /* la UI no puede frenar esto */ }
  };

  // ── Fase 0 · Preparar (sin red) ───────────────────────────────────────────
  aviso('preparando');
  const yo = useAuthStore.getState().currentUser;
  if (!yo) return SIN_CUENTA;

  const accountId = yo.id;

  // T-314: desde acá nada más entra al buzón, salvo el estado final. Sin esto,
  // un debounce o un envío en vuelo lo vuelve a llenar después de la purga.
  cerrarEnvios();
  borrando = true;
  try {
    return await borrarConEnviosCerrados(accountId, aviso, opts);
  } finally {
    borrando = false;
    abrirEnvios();
  }
}

/** Mientras `deleteAccount` corre, el reintento no toca nada. */
let borrando = false;

async function borrarConEnviosCerrados(
  accountId: string,
  aviso: (fase: DeleteProgress['fase']) => void,
  opts: Opciones,
): Promise<DeleteOutcome> {
  detenerSyncDe(accountId);

  let topics: string[] = [];
  try {
    topics = await topicsDeLaCuenta();
  } catch {
    // Sin topics derivados no se puede purgar, pero el borrado local SÍ tiene
    // que ocurrir: es lo que la tienda exige y lo que el usuario pidió.
    topics = [];
  }

  // El diario va PRIMERO y sin esperar red: desde acá, si la app muere en
  // cualquier punto, el borrado se retoma.
  const diario: DeleteJournal = {
    accountId,
    uidServidor: uidGuardado(accountId),
    invitado: useAuthStore.getState().currentUser?.authProvider === 'guest',
    // Desde el arranque: la sesión del buzón se conserva hasta que termine.
    cuentaEnServidor: 'pendiente',
    preparado: false,
    nombreAnonimo: opts.nombreAnonimo ?? 'Cuenta borrada',
    pendientes: topics,
    emisor: deviceId(),
    purgados: 0,
    ultimaCuenta: esLaUltimaCuenta(accountId),
    startedAt: Date.now(),
  };
  try { writeJournal(diario); } catch { /* sin diario se borra igual, sin reintento */ }

  // ── Fase 1 · Preparar el aviso (sin red) ──────────────────────────────────
  await preparar(diario);
  if (!diario.uidServidor) {
    await conTimeout(uidDeQuienBorra(accountId).then(uid => {
      if (!uid) return;
      diario.uidServidor = uid;
      guardar(diario);
    }), ESPERA_UID_MS);
  }

  // ── Fase 2 · Borrar lo local (siempre, y ANTES de esperar a la red) ──────
  // T-265: la ventana en que la app podía morir con la cuenta viva eran las dos
  // esperas de red. Los topics ya están en el diario y la prenda sigue en pie,
  // así que lo que viene después no necesita nada de lo que se barre acá.
  // **La sesión NO se cierra todavía**: `currentUser -> null` hace que el
  // coordinador de sesión purgue la sesión del buzón, y `deleteMyAccount` (3b)
  // la necesita. Si la app muere acá, el diario la termina al arrancar.
  aviso('borrando');
  borrarLoLocal(accountId);

  // ── Fase 3 · Purgar el buzón ──────────────────────────────────────────────
  aviso('purgando');
  const presupuesto = opts.timeoutMs ?? TIMEOUT_PURGA_MS;
  // Puede seguir de fondo después del presupuesto: si entra alguien o cambia la
  // sesión, se corta.
  const esSuya = async () => (await duenioDeLaSesion(diario)) === 'propia';
  await conTimeout(esperarEnviosEnVuelo().then(() => purgar(diario, esSuya)), presupuesto);

  // ── Fase 3b · La cuenta en el servidor (auditoría pre-tiendas, B-1) ──────
  // Al final (T-314): sin la sesión no se puede purgar ni publicar lo que falte.
  await bajaDePushAntesDeBorrar(presupuesto);
  await conTimeout(borrarCuentaSiToca(diario).then(() => undefined), presupuesto);

  // ── Fase 3c · Cerrar la sesión (ahora sí) ────────────────────────────────
  salir(diario);
  if (diario.cuentaEnServidor !== 'pendiente') {
    try { await signOutOfDirectory(); } catch { /* … */ }
  }

  // ── Fase 4 · Destruir la identidad del aparato (sólo si corresponde) ─────
  const puedeDestruir = puedeDestruirIdentidad(diario);
  if (puedeDestruir) {
    try { destruirIdentidadDelAparato(); } catch { /* no bloquea el borrado */ }
    /**
     * El registro de errores es del APARATO, no de la cuenta: no lleva el
     * sufijo `::u:` y por eso `barrerScope` de la fase 3 no lo ve (T-078 §5.1).
     * Se va acá, con la identidad, que es el otro dato de este mismo nivel — un
     * stack trace guardado puede nombrar cualquier cosa que hubiera en memoria,
     * así que sobrevivir al borrado de la última cuenta no es aceptable.
     */
    try { clearErrors(); } catch { /* … */ }
  }

  return resultado(diario, puedeDestruir);
}

let reanudando: Promise<DeleteOutcome | null> | null = null;

/**
 * Retoma un borrado interrumpido. Se llama sin bloquear: al arrancar, al volver
 * al frente y cada tanto (`reintentoDeBorrado`).
 *
 * Idempotente: sin diario no hace nada y **no toca la red**.
 */
export function resumePendingDeletion(opts: { timeoutMs?: number } = {}): Promise<DeleteOutcome | null> {
  return (reanudando ??= reanudar(opts).finally(() => { reanudando = null; }));
}

async function reanudar(opts: { timeoutMs?: number }): Promise<DeleteOutcome | null> {
  const diario = readJournal();
  if (borrando || !diario) return null;

  // Seguir sería borrarle la cuenta que está usando.
  if (entroDeNuevo(diario)) {
    cancelar(diario);
    recordError({ message: 'borrado de cuenta: cancelado, la cuenta volvió a entrar', fatal: false });
    try { clearJournal(); } catch { /* … */ }
    return { ...SIN_CUENTA, aviso: 'cancelado' };
  }
  if (purgaEnCurso(diario)) return null;

  // T-265: si la app murió antes de salir, se termina lo local antes de tocar la red.
  const sinSalir = !diario.salio;
  const esLaActiva = useAuthStore.getState().currentUser?.id === diario.accountId;
  if (sinSalir) detenerSyncDe(diario.accountId);
  // T-314: con la cuenta todavía activa, su sync podría publicar encima de la purga.
  if (esLaActiva) cerrarEnvios();
  try {
    if (diario.preparado === false && esLaActiva) await preparar(diario);
    // Sin ninguna espera entre haber mirado quién está y cerrarle la sesión.
    if (sinSalir) {
      borrarLoLocal(diario.accountId);
      salir(diario);
    }
    const tope = opts.timeoutMs ?? TIMEOUT_REANUDAR_MS;
    await conTimeout(completarEnServidor(diario, TIMEOUT_PURGA_MS), tope);
    // Sin nadie adentro, este teléfono no debe recibir más avisos.
    if (!useAuthStore.getState().currentUser && diario.cuentaEnServidor === 'pendiente') {
      await bajaDePushAntesDeBorrar(TIMEOUT_PURGA_MS);
    }
  } finally {
    if (esLaActiva) abrirEnvios();
  }

  const puedeDestruir = puedeDestruirIdentidad(diario);
  if (puedeDestruir) {
    try { destruirIdentidadDelAparato(); } catch { /* … */ }
  }
  const r = resultado(diario, puedeDestruir);
  // Un invitado sin sesión nunca tuvo cuenta en el servidor: no hay qué avisar.
  const habiaCuenta = !diario.invitado || !!diario.uidServidor;
  return diario.cuentaEnServidor === 'abandonada' && habiaCuenta ? { ...r, aviso: 'abandonado' } : r;
}

/**
 * Salidas de grupo, perfil anónimo y estado final sellado: todo local. Se puede
 * repetir, que es lo que hace el reintento si la app murió a la mitad.
 */
async function preparar(diario: DeleteJournal): Promise<void> {
  const { accountId } = diario;
  const nombre = diario.nombreAnonimo ?? 'Cuenta borrada';
  try {
    // T-187 (decisión PO 2026-09-27): salgo primero de los grupos donde no
    // debo ni me deben. Donde queda saldo abierto sigo como miembro: el grupo
    // necesita seguir viendo esa deuda (regla #3, borrar ≠ liquidar).
    const gruposASalir = gruposParaSalir(
      accountId,
      useGroupStore.getState().groups,
      useExpenseStore.getState().expenses,
      usePaymentStore.getState().payments,
    );
    for (const id of gruposASalir) {
      useGroupStore.getState().leaveGroup(id, accountId);
    }
    anonymizeSelf(nombre);
    // Se publica recién DESPUÉS de purgar (T-314): publicado antes, la purga se
    // lo llevaba y los demás seguían viendo nombre y foto.
    diario.finales = await estadosFinales(accountId, nombre);
  } catch { /* el aviso es best-effort, por definición */ }
  detenerSyncDe(accountId);   // lo que agendó `leaveGroup`
  const finales = diario.finales ?? {};
  // Los de grupo al final: si la cuota se agota reponiendo, lo demás ya se purgó.
  diario.pendientes = [...diario.pendientes.filter(t => !finales[t]), ...Object.keys(finales)];
  diario.preparado = true;
  guardar(diario);
}

/** Cierra la sesión de la app y deja anotado que esa cuenta ya salió. */
function salir(diario: DeleteJournal): void {
  cerrarSesionDe(diario.accountId, diario.cuentaEnServidor === 'pendiente');
  diario.salio = true;
  guardar(diario);
}

function resultado(diario: DeleteJournal, prendaDestruida: boolean): DeleteOutcome {
  if (terminado(diario)) {
    try { clearJournal(); } catch { /* … */ }
  }
  return {
    ok: true,
    topicsPurgados: diario.purgados,
    topicsPendientes: diario.pendientes.length,
    prendaDestruida,
    pendiente: !terminado(diario),
  };
}

/**
 * Una sola condición para los dos caminos. El `ultimaCuenta` del diario es de
 * cuando se empezó a borrar: desde entonces pudo entrar otra cuenta o un
 * invitado (que no figura en el índice) con la misma identidad. Ante la duda,
 * no se destruye.
 */
function puedeDestruirIdentidad(diario: DeleteJournal): boolean {
  return diario.ultimaCuenta && diario.pendientes.length === 0
    && esLaUltimaCuenta(diario.accountId) && !hayOtraSesion(diario.accountId);
}

function hayOtraSesion(accountId: string): boolean {
  const u = useAuthStore.getState().currentUser;
  return !!u && u.id !== accountId;
}

/** El barrido local. Todo lo que lleva el id de la cuenta, de todos los buckets. */
function borrarLoLocal(accountId: string): void {
  // -1 · congelar el scope: la sesión sigue viva durante la red y nada que se
  //      guarde mientras tanto puede resucitar lo que se barre acá.
  intentar(() => congelarScope(accountId));
  // 0 · escrituras diferidas (T-156) ANTES que nada: una que vaciara después
  //     del barrido resucitaría el dato que se acaba de borrar.
  intentar(() => discardScopedWrites());
  // El registro de topics es del aparato: se van los de esta cuenta, que ya
  // están en el diario.
  intentar(() => olvidarTopicsPublicados(topicsPublicadosPor(uid => uid === accountId || esYo(uid))));
  // 1 · lo que lleva el sufijo `::u:` — la misma función que usa la purga de
  //     fusiones, no una copia (T-057).
  intentar(() => barrerScope(accountId));
  // 2 · el contador del tier: lleva el id EN EL MEDIO de la clave y el barrido
  //     por sufijo no lo ve.
  intentar(() => purgeUser(accountId));
  // 3 · el índice de identidad, o la cuenta «borrada» revive con el mismo id.
  intentar(() => forgetAccount(accountId));
  // 4 · el log de fusiones, que es una lista sin scope.
  intentar(() => olvidarFusionesDe(accountId));
}

/**
 * La sesión — sólo si sigue siendo la de esta cuenta (al reanudar pudo haber
 * entrado otra). `conservarSesionDelBuzon` si la cuenta del servidor sigue
 * pendiente: el reintento al arrancar la necesita.
 */
function cerrarSesionDe(accountId: string, conservarSesionDelBuzon: boolean): void {
  intentar(() => {
    if (useAuthStore.getState().currentUser?.id !== accountId) return;
    useAuthStore.getState().signOut({ conservarSesionDelBuzon });
  });
  // Último barrido, ya sin sesión: lo diferido que se armó durante la espera y
  // lo que haya escapado se va, y recién ahí se descongela.
  intentar(() => discardScopedWrites());
  intentar(() => barrerScope(accountId));
  intentar(() => liberarScope(accountId));
}

/**
 * Corta el sync de la cuenta que se borra (entrante y publicaciones). Sólo si
 * es la activa: al reanudar puede haber entrado otra y su sync no se toca.
 * Perezoso: `relayEngine` arrastra el motor.
 */
function detenerSyncDe(accountId: string): void {
  intentar(() => {
    if (useAuthStore.getState().currentUser?.id !== accountId) return;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const eng = require('@/src/sync/motor/relayEngine') as typeof import('@/src/sync/motor/relayEngine');
    eng.stopRelay();
    eng.cancelPendingPublishes();
    vaciarCola();
  });
}

function intentar(fn: () => void): void {
  try { fn(); } catch { /* ningún paso puede impedir los siguientes */ }
}

function esLaUltimaCuenta(accountId: string): boolean {
  try {
    const { known } = useAuthStore.getState().identitySnapshot();
    return known.every(a => a.accountId === accountId);
  } catch {
    // Ante la duda, NO es la última: conservar la prenda de más es basura;
    // destruirla de menos es irreversible.
    return false;
  }
}
