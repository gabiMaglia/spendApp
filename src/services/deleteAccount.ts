import { useAuthStore, forgetAccount } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { barrerScope, olvidarFusionesDe } from '@/src/store/accountLink';
import { purgeUser } from '@/src/store/tierStore';
import { readJournal, writeJournal, clearJournal, type DeleteJournal } from '@/src/store/deleteJournal';
import { signOutOfDirectory } from '@/src/sync/sesion/directoryAuth';
import { destruirIdentidadDelAparato } from '@/src/store/identityStore';
import { discardScopedWrites, congelarScope, liberarScope } from '@/src/store/userScope';
import { clearErrors } from './errorLog';
import { anonymizeSelf } from './anonymizeSelf';
import { topicsDeLaCuenta } from './deleteTopics';
import { gruposParaSalir } from './salidasAlBorrar';
import { purgar, borrarCuentaDelServidor, terminado } from './deleteAccountRed';
import { darDeBajaPush } from './push/iniciarPush';

/**
 * Borrado de cuenta (T-074). Requisito duro de las dos tiendas.
 *
 * **Lo que hace que esto sea difícil no es qué borrar: es el ORDEN**, y que el
 * orden se pueda interrumpir. Dos restricciones lo gobiernan, y las dos vienen
 * de que la prenda del buzón vive en el aparato (ADR-009):
 *
 *  1. **Los topics se derivan ANTES de borrar**, porque salen de claves que el
 *     borrado destruye.
 *  2. **La prenda se destruye DESPUÉS de purgar el buzón, nunca antes.** Al
 *     revés no hay vuelta atrás: sin la prenda, esos sobres sólo los levanta el
 *     TTL de 30 días. Ya pasó una vez con `wipeAllAccounts()`.
 *
 * Y una regla de producto que las tiendas tampoco negocian: **el borrado local
 * procede aunque no haya red.** Un borrado que se cuelga esperando internet no
 * es un borrado. Lo que quede sin purgar queda anotado en el diario y se
 * reintenta al arrancar.
 */

/** Presupuesto de red de la fase 2. Se agota y se sigue borrando igual. */
export const TIMEOUT_PURGA_MS = 10_000;

export type DeleteProgress = { fase: 'preparando' | 'purgando' | 'borrando' };

export type DeleteOutcome = {
  ok: true;
  topicsPurgados: number;
  /** > 0 ⇒ quedó buzón sin purgar; se reintenta al arrancar. */
  topicsPendientes: number;
  prendaDestruida: boolean;
};

const SIN_CUENTA: DeleteOutcome = {
  ok: true, topicsPurgados: 0, topicsPendientes: 0, prendaDestruida: false,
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
  const gruposDelScope = useGroupKeyStore.getState().keys.map(k => k.groupId);

  let pendientes: string[] = [];
  try {
    pendientes = await topicsDeLaCuenta();
  } catch {
    // Sin topics derivados no se puede purgar, pero el borrado local SÍ tiene
    // que ocurrir: es lo que la tienda exige y lo que el usuario pidió.
    pendientes = [];
  }

  const diario: DeleteJournal = {
    accountId,
    pendientes,
    purgados: 0,
    ultimaCuenta: esLaUltimaCuenta(accountId),
    startedAt: Date.now(),
  };
  // A partir de acá el borrado es reanudable.
  try { writeJournal(diario); } catch { /* sin diario se borra igual, sin reintento */ }

  // ── Fase 1 · Anunciar ─────────────────────────────────────────────────────
  // Va ANTES de purgar: publicar después volvería a llenar el buzón recién
  // vaciado. Best-effort — si no hay red, el aviso no sale y el borrado sigue.
  try {
    // T-187 (decisión PO 2026-09-27): salgo primero de los grupos donde no
    // debo ni me deben — es una llamada LOCAL y sincrónica (conBaja), así que
    // corre siempre, con o sin red. `publicarGrupos` de abajo, que SÍ depende
    // de la red, publica el roster ya actualizado. Donde queda saldo abierto
    // en alguna moneda sigo como miembro: el grupo necesita seguir viendo esa
    // deuda (regla #3, borrar ≠ liquidar).
    const gruposASalir = gruposParaSalir(
      accountId,
      useGroupStore.getState().groups,
      useExpenseStore.getState().expenses,
      usePaymentStore.getState().payments,
    );
    for (const id of gruposASalir) {
      useGroupStore.getState().leaveGroup(id, accountId);
    }

    anonymizeSelf(opts.nombreAnonimo ?? 'Cuenta borrada');
    await conTimeout(publicarGrupos(gruposDelScope), opts.timeoutMs ?? TIMEOUT_PURGA_MS);
  } catch { /* el aviso es best-effort, por definición */ }

  // ── Fase 2 · Borrar lo local (siempre, y ANTES de esperar a la red) ──────
  // T-265: la ventana en que la app podía morir con la cuenta viva eran las dos
  // esperas de red. Los topics ya están en el diario y la prenda sigue en pie,
  // así que lo que viene después no necesita nada de lo que se barre acá.
  // **La sesión NO se cierra todavía**: `currentUser -> null` hace que el
  // coordinador de sesión purgue la sesión del buzón, y `deleteMyAccount` (3b)
  // la necesita. Si la app muere acá, el diario la termina al arrancar.
  aviso('borrando');
  detenerSyncDe(accountId);
  borrarLoLocal(accountId);

  // ── Fase 3 · Purgar el buzón ──────────────────────────────────────────────
  aviso('purgando');
  await conTimeout(purgar(diario), opts.timeoutMs ?? TIMEOUT_PURGA_MS);

  // ── Fase 3b · La cuenta en el servidor (auditoría pre-tiendas, B-1) ──────
  await bajaDePushAntesDeBorrar(opts.timeoutMs ?? TIMEOUT_PURGA_MS);
  await conTimeout(borrarCuentaDelServidor(diario).then(() => undefined), opts.timeoutMs ?? TIMEOUT_PURGA_MS);

  // ── Fase 3c · Cerrar la sesión (ahora sí) ────────────────────────────────
  cerrarSesionDe(accountId, diario.cuentaEnServidor === 'pendiente');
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

  if (terminado(diario)) {
    try { clearJournal(); } catch { /* … */ }
  }

  return {
    ok: true,
    topicsPurgados: diario.purgados,
    topicsPendientes: diario.pendientes.length,
    prendaDestruida: puedeDestruir,
  };
}

/**
 * Retoma un borrado interrumpido. Se llama en el arranque, sin bloquearlo.
 *
 * Idempotente: sin diario no hace nada y **no toca la red**.
 */
export async function resumePendingDeletion(): Promise<DeleteOutcome | null> {
  const diario = readJournal();
  if (!diario) return null;

  // T-265: si la app murió antes de la fase local, la cuenta sigue viva y
  // «anonimizada»; se termina el barrido (idempotente) antes de tocar la red.
  // La sesión se cierra DESPUÉS de `deleteMyAccount`, que la necesita.
  detenerSyncDe(diario.accountId);
  borrarLoLocal(diario.accountId);

  if (diario.pendientes.length > 0) {
    await purgar(diario);
  }
  if (diario.cuentaEnServidor === 'pendiente') {
    await bajaDePushAntesDeBorrar(TIMEOUT_PURGA_MS);
    // Recién ahora se cierra la sesión que se conservó para este reintento.
    if (await borrarCuentaDelServidor(diario)) {
      try { await signOutOfDirectory(); } catch { /* … */ }
    }
  }
  cerrarSesionDe(diario.accountId, diario.cuentaEnServidor === 'pendiente');

  const puedeDestruir = puedeDestruirIdentidad(diario);
  if (puedeDestruir) {
    try { destruirIdentidadDelAparato(); } catch { /* … */ }
  }
  if (terminado(diario)) {
    try { clearJournal(); } catch { /* … */ }
  }

  return {
    ok: true,
    topicsPurgados: diario.purgados,
    topicsPendientes: diario.pendientes.length,
    prendaDestruida: puedeDestruir,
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

/** Publica el aviso en cada grupo. Perezoso: `relayEngine` arrastra el motor. */
async function publicarGrupos(groupIds: string[]): Promise<void> {
  if (groupIds.length === 0) return;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { publishNow } = require('@/src/sync/motor/relayEngine') as typeof import('@/src/sync/motor/relayEngine');
  for (const id of groupIds) {
    /**
     * **`forzar` a propósito** (T-089): un grupo que este teléfono no drenó
     * tiene la publicación bloqueada, y acá eso dejaría el nombre y la foto de
     * la persona en el aparato de todos **para siempre**. Se acepta el riesgo
     * —este envío puede republicar estado viejo de ese grupo— porque la
     * alternativa es incumplir lo que la pantalla de borrado promete.
     */
    try { await publishNow(id, { forzar: true, notificar: false }); } catch { /* best-effort */ }
  }
}

/**
 * T-299 (ADR-018): `unregister_push` exige sesión y `delete_my_account` la
 * destruye, así que la baja va ANTES. Idempotente (sin registro no toca la red)
 * y con medio presupuesto propio: una baja colgada no frena el borrado.
 */
function bajaDePushAntesDeBorrar(presupuestoMs: number): Promise<void> {
  return conTimeout(darDeBajaPush(), presupuestoMs / 2);
}

/** El presupuesto de red. Al vencer se sigue: el usuario no espera a internet. */
function conTimeout(p: Promise<void>, ms: number): Promise<void> {
  return new Promise<void>(resolve => {
    const t = setTimeout(resolve, ms);
    void p.then(() => { clearTimeout(t); resolve(); })
          .catch(() => { clearTimeout(t); resolve(); });
  });
}
