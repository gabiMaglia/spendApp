import { archivarTraspasados, republicarMarcasDeTraspaso } from '@/src/services/archivarTraspasados';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useUserStore } from '@/src/store/userStore';
import { adoptarMonedaDelPresupuesto } from '@/src/services/monedaDelPresupuesto';
import { usePersonalStore } from '@/src/store/personalStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { useCommentStore } from '@/src/store/commentStore';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useSettingsStore, esMonedaSoportada, DEFAULT_DISPLAY_CURRENCY } from '@/src/store/settingsStore';
import { useLangStore } from '@/src/store/langStore';
import { SUPPORTED_LANGUAGES, type SupportedLanguage } from '@/src/i18n';
import { esSkinId, SKIN_INICIAL } from '@/src/skins/registry';
import { conAlta, quedeAfuera, rosterDe } from '@/src/algorithms/roster';
import { esYo, misIdentidades, aliasPersistidos, restaurarAlias } from '@/src/store/identityAlias';
import { schedulePublish, anunciarMiTarjeta } from '@/src/sync/motor/relayEngine';
import { conservarCopias } from '@/src/sync/contactos/llegadas';
import { marcarConTopic } from '@/src/sync/motor/pendingDrain';
import { exportarContactos, restaurarContactos } from '@/src/sync/contactos/contactChannel';
import { syncedNow } from '@/src/utils/syncedClock';
import { useBloqueoStore } from '@/src/store/bloqueoStore';
import { BACKUP_FORMAT, BACKUP_VERSION, parseBackup, type BackupFile } from './backupFormato';
import { separarLoConservado, esRespaldoAjeno, archivadoCon } from './backupConservados';

export { BACKUP_FORMAT, BACKUP_VERSION, parseBackup, type BackupFile };

/**
 * Backup completo `.hushsplit`: exporta TODOS los datos locales a un archivo JSON
 * versionado y los re-importa con semántica **RESTORE**: lo que está en el
 * archivo queda como en él (revierte cambios, descarta lo agregado después),
 * salvo los grupos creados después de exportarlo, que se conservan; uno de otra
 * cuenta sólo agrega. Decisión PO 2026-07-21, cambiada el 2026-12-27 (T-346).
 *
 * También refresca `authStore.currentUser` (de donde sale el nombre del perfil)
 * con el registro del usuario de sesión que venga en el backup.
 */

// ── T-213 · Cobertura del backup ────────────────────────────────────────────
//
// `src/store/accountLink.ts` ya lleva la lista completa de qué persiste
// SCOPEADO POR CUENTA (`COBERTURA_FUSION` ∪ `EXCLUIDOS_FUSION`, con el guard
// `accountCoverage.test.ts` que la mantiene sincronizada con `src/` de
// verdad). Esta sección responde la pregunta SIGUIENTE, que es distinta:
// de todo eso, ¿qué exporta el backup? El guard de este archivo
// (`backupCobertura.guard.test.ts`) exige que cada módulo de esa lista esté
// clasificado ACÁ — en una tabla o en la otra, nunca en ninguna, nunca en
// las dos.

/** Módulo scopeado por cuenta → a qué campo de `BackupFile` va. */
export const INCLUIDOS_BACKUP: Record<string, string> = {
  'store/groupStore':      'groups',
  'store/expenseStore':    'expenses',
  'store/paymentStore':    'payments',
  'store/userStore':       'users',
  'store/recurringStore':  'recurring',
  'store/commentStore':    'comments',
  'store/personalStore':   'personalEntries + personalBudget',
  'store/groupKeyStore':   'groupKeys',
  'store/archiveStore':    'archived (ids + reasons)',
  'store/bloqueoStore':    'bloqueados (T-235)',
  'store/settingsStore':   'settings (displayCurrency, lastPersonalCurrency, skin, toggles de notificación — NO reduceAnimations, ver BackupFile.settings)',
  'store/identityAlias':   'aliases',
  'sync/contactos/contactPeers':     'contacts.peers + contacts.cardSent',
  'sync/contactos/contactChannel':   'contacts.secret — a diferencia de la FUSIÓN (que lo excluye porque adoptar el de otra cuenta invalidaría códigos ya mostrados), el backup SÍ lo lleva: es un archivo propio para restaurar en OTRO dispositivo, no una fusión de dos cuentas activas — no hay códigos ajenos que invalidar.',
};

/** Módulo scopeado por cuenta → por qué el backup NO lo exporta. */
export const EXCLUIDOS_BACKUP: Record<string, string> = {
  'sync/contactos/llegadas':
    'group_arrivals_v1: reintentos en curso de este teléfono (T-360). Las claves sin grupo que traiga el respaldo se vuelven a anotar solas.',
  'sync/contactos/buzonesViejos':
    'Secretos de los buzones de identidades viejas (T-353). No van al archivo en claro: sirven para recibir entregas envueltas a las claves de ESTE aparato, que un teléfono nuevo no tiene.',
  'sync/adaptadores/hushsplit/almacen':
    'Ledger de cubos publicados y rebanadas aplicadas (T-191): caché de «¿ya lo mandé/apliqué?» de ESTE dispositivo. En otro teléfono no vale nada y sería activamente peor (declararía cubos de otro dispositivo como ya publicados); al restaurar, `marcarConTopic` fuerza una publicación y relectura completas. (T-206-A)',
  'sync/motor/fallosPersistidos':
    'Cuenta de reintentos de la lectura de ESTE teléfono (T-404). Restaurar vuelve a leer el buzón y cuenta de nuevo.',
  'sync/motor/cursor':
    'Hasta dónde leyó cada cuenta cada buzón (T-315). En otro teléfono dejaría sin bajar lo que allí no está: al restaurar se relee.',
  'store/noticeInboxStore':
    'Bandeja de avisos: estado de lectura LOCAL a este dispositivo, no data que alguien quiera "restaurar" — un backup que resucita avisos ya leídos como no-leídos sería peor que no llevarlos. Decisión PO T-213.',
  'sync/motor/pendingDrain':
    'Marcas "este grupo todavía no drenó su buzón" (T-089): estado transitorio de ESTE aparato sincronizando, no data de la cuenta. Restaurar una marca vieja en otro teléfono no tiene sentido — el drenaje real depende del buzón, no de esta marca; y `applyBackup` ya corre `marcarConTopic` sobre TODOS los grupos del backup, que es el mecanismo que la vuelve a poner cuando hace falta.',
  'sync/motor/publicacionPendiente':
    'Cola de «este grupo tiene cambios sin publicar» y «esta salida no salió» (T-252): estado de ESTE aparato sincronizando. En otro teléfono no significa nada; `applyBackup` ya dispara una publicación de cada grupo restaurado.',
  'store/entregasStore':
    'Claves de grupo que este aparato todavía debe entregar y las wraps ya vistas (T-356): pendientes de ESTE teléfono, atados a invitaciones que el backup tampoco lleva.',
  'store/identityStore':
    'La parte de este módulo que pasa por `writeScoped` es invitaciones/joins EN CURSO de este aparato (`invites_v1`/`pending_joins_v1`/`contact_invites_v1`/`contact_pending_claims_v1`), no data durable de la cuenta — se reconstruye re-emitiendo o re-aceptando la invitación. Las claves privadas del dispositivo (`identity_v1`/`owner_secret_v1`/`wrapkeys_v1`) son harina de otro costal: no pasan por `writeScoped` (por eso ni siquiera están en `COBERTURA_FUSION`/`EXCLUIDOS_FUSION`) y un teléfono nuevo genera las suyas — nunca se exportan.',
  'store/misPerfilesViejos':
    'Qué grupos ya revisé y qué vi llegar de mis perfiles viejos (T-338): se rearma al leer el buzón entero. En un teléfono nuevo tiene que empezar vacío, para que cada grupo se revise ahí.',
  'store/userScope':
    'No es data: es el mecanismo de scoping mismo (`writeScoped` está acá porque este módulo lo DEFINE). Mismo motivo que en `EXCLUIDOS_FUSION`.',
  'services/recurrentesDelTraspaso':
    'Diario de un traspaso en curso (T-352), traspasos hechos en ESTE teléfono y avisos de recurrentes rezagados ya descartados (T-396). No viaja en el respaldo.',
  'services/archivarTraspasados':
    'Qué marcas de traspaso ya publiqué (T-311, T-383): sin ella se publican una vez más, y nada más.',
  'services/runMigrateReplicated':
    'Marca one-shot "esta cuenta ya migró sus réplicas" (ADR-006), no data del usuario. Restaurarla no protege nada: la migración real ya corrió o no hace falta, y de haber quedado pendiente, `rehydrateForActiveUser` la vuelve a intentar sola.',
  'sync/confianza/authorHealth':
    'Medición diagnóstica de la fase B de ADR-004 (pantalla DEV), no data del usuario — se vuelve a acumular con el uso. Mismo motivo que en `EXCLUIDOS_FUSION`.',
  'sync/confianza/verdictCache':
    'Caché de veredictos de firma ya calculados (T-041), reconstruible verificando de nuevo. Mismo motivo que en `EXCLUIDOS_FUSION`.',
  'sync/confianza/authorKeysCache':
    'Caché de públicas que el directorio ya devolvió (T-041), reconstruible consultando el directorio de nuevo. Mismo motivo que en `EXCLUIDOS_FUSION`.',
  'sync/confianza/ratchet':
    'Trinquete "a este autor ya le vimos firmar" (T-041): hoy sólo mide, no bloquea nada, y se retraba solo con la próxima firma válida. Mismo motivo que en `EXCLUIDOS_FUSION`.',
  'sync/avisos/syncDownNotices':
    'Acuse local "a este grupo ya le avisé que dejó de sincronizar", para no repetir el aviso — es el registro de algo que YA se dijo en ESTE teléfono, no data de la cuenta. Mismo motivo que en `EXCLUIDOS_FUSION`.',
  'services/noticeDedupe':
    'Dedupe persistido de avisos por reintento (T-172): mismo caso que `syncDownNotices`, el registro de "esto YA se avisó" en este dispositivo, no data de la cuenta.',
  'sync/confianza/recordHealthStore':
    'Medición diagnóstica de T-041 (cuántos registros verificaron), no data del usuario — se reacumula con el uso. Mismo motivo que en `EXCLUIDOS_FUSION`.',
  'sync/invitaciones/groupKeyOffers':
    'Ofertas de clave de grupo por remitente (T-136): estado de una decisión pendiente de ESTE teléfono ahora mismo. Restaurarlas en otro dispositivo (u horas después) no tiene sentido — las ofertas reales las reenvía `relayEngine.reenviarClavesDeGrupo` en cada arranque.',
};

/** Arma el backup leyendo el estado actual de todos los stores. */
export function buildBackup(): BackupFile {
  return {
    format:          BACKUP_FORMAT,
    version:         BACKUP_VERSION,
    exportedAt:      Date.now(),
    groups:          useGroupStore.getState().groups,
    expenses:        useExpenseStore.getState().expenses,
    payments:        usePaymentStore.getState().payments,
    users:           useUserStore.getState().users,
    personalEntries: usePersonalStore.getState().entries,
    personalBudget:  usePersonalStore.getState().budget,
    recurring:       useRecurringStore.getState().recurring,
    comments:        useCommentStore.getState().comments,
    ownerId:         useAuthStore.getState().currentUser?.id,
    groupKeys:       useGroupKeyStore.getState().keys,
    archived: {
      ids:     useArchiveStore.getState().archivedIds,
      reasons: useArchiveStore.getState().reasons,
    },
    bloqueados: useBloqueoStore.getState().bloqueados,
    settings: {
      displayCurrency:  useSettingsStore.getState().displayCurrency,
      language:         useLangStore.getState().choice,
      skin:             useSettingsStore.getState().skin,
      notifExpenses:    useSettingsStore.getState().notifExpenses,
      notifDeletions:   useSettingsStore.getState().notifDeletions,
      notifInvites:     useSettingsStore.getState().notifInvites,
      notifSettlements: useSettingsStore.getState().notifSettlements,
      lastPersonalCurrency: useSettingsStore.getState().lastPersonalCurrency ?? undefined,
    },
    contacts: exportarContactos(),
    aliases:  aliasPersistidos(),
  };
}

/** Serializa el backup a string JSON (indentado, para que el archivo sea legible). */
export function serializeBackup(backup: BackupFile): string {
  return JSON.stringify(backup, null, 2);
}

/**
 * Restaura el contenido del backup. Lo que está en el archivo REEMPLAZA a lo
 * local; qué se conserva y qué entra lo decide `backupConservados.ts` (T-346).
 * Técnica: dejar en cada colección sólo lo conservado y `mergeXxx` lo del
 * archivo encima, sin agregar métodos nuevos a los stores. Lo conservado está en
 * el disco de antes y en el de después: un corte a mitad no lo pierde.
 */
export function applyBackup(backup: BackupFile): void {
  const { ids, personas, conservado, archivo } = separarLoConservado(backup);

  useGroupStore.setState({ groups: conservado.groups });
  useGroupStore.getState().mergeGroups(archivo.groups);

  useExpenseStore.setState({ expenses: conservado.expenses });
  useExpenseStore.getState().mergeExpenses(archivo.expenses);

  usePaymentStore.setState({ payments: conservado.payments });
  usePaymentStore.getState().mergePayments(archivo.payments);

  useUserStore.setState({ users: conservado.users });
  useUserStore.getState().mergeUsers(archivo.users);

  usePersonalStore.setState({ entries: [] });
  usePersonalStore.getState().mergeEntries(backup.personalEntries);
  usePersonalStore.getState().setBudget(backup.personalBudget);

  // Plantillas recurrentes y comentarios, con el mismo criterio: si el backup no
  // los trae (es anterior a estas features), de sus grupos y de lo personal no
  // queda ninguno.
  useRecurringStore.setState({ recurring: conservado.recurring });
  useRecurringStore.getState().mergeRecurring(archivo.recurring);

  useCommentStore.setState({ comments: conservado.comments });
  useCommentStore.getState().mergeComments(archivo.comments);

  /**
   * V1 (verifier, T-191 segunda tanda): un restore REEMPLAZA los stores de
   * cada grupo — no es un merge incremental. El cursor del topic, el ledger
   * de cubos publicados y las rebanadas ya aplicadas de otros emisores
   * (`appliedSlices`) siguen apuntando al estado de ANTES del restore. Sin
   * resetearlos, un manifiesto futuro que declare las MISMAS ckeys de
   * siempre se da por cumplido contra aplicaciones de un mundo que el
   * restore acaba de borrar — hasta 20 días de datos incompletos (la
   * ventana de renovación), sin ningún error visible.
   *
   * `adoptKeys` (el camino de T-188b, más abajo) SÓLO llama a
   * `marcarConTopic` cuando ve un cambio de clave/época — con la MISMA
   * clave (el caso normal: restaurar un backup propio en el mismo
   * dispositivo, o en uno nuevo pero ya emparejado) no ve ningún cambio y
   * nunca dispara nada. Por eso esto corre ACÁ, incondicional al `ownerId`
   * del backup: cualquier grupo con clave local, restaurado o no por T-188b,
   * tiene sus stores recién reemplazados y necesita el mismo reset.
   */
  void marcarConTopic(archivo.groups.map(g => g.id));
  conservarCopias(archivo.groups.map(g => g.id));

  // El nombre del perfil sale de authStore (no de userStore): refrescar el
  // usuario de sesión con su registro restaurado, si viene en el backup.
  const current = useAuthStore.getState().currentUser;
  if (current && !esRespaldoAjeno(backup)) {
    const restored = backup.users.find(u => u.id === current.id);
    if (restored) useAuthStore.getState().setUser(restored);
  }

  /**
   * T-188b · claves + re-entrada — **sólo si el backup es MÍO**.
   *
   * `esYo` (no una comparación literal): cubre también un `ownerId` que sea un
   * alias mío de una fusión de cuentas vieja (T-048), no sólo el id activo.
   * Un backup AJENO (`ownerId` de otra persona, importado con confirmación
   * explícita en la pantalla) trae los datos —igual que siempre, RESTORE— pero
   * NUNCA sus claves ni un alta mía: adoptar la clave de un grupo que no es
   * mío sería leer conversaciones ajenas sin haber sido invitado, y darse de
   * alta ahí es autoinvitarse a un grupo de otra persona.
   *
   * T-213 (QA, defecto 3): `archived`/`settings` entran al MISMO gate, no
   * SIEMPRE como en la primera versión de este ticket. Son preferencias del
   * DUEÑO del archivo (qué idioma usa, qué grupos tiene archivados), no
   * datos del grupo que un backup ajeno trae para consulta — pisarlas con
   * las de otra persona sería el mismo tipo de apropiación que adoptar su
   * clave de grupo, sólo que de la cuenta en vez del grupo.
   */
  if (backup.ownerId !== undefined && esYo(backup.ownerId)) {
    if (backup.archived) {
      const { ids: archivados, reasons } = archivadoCon(ids, backup.archived);
      useArchiveStore.getState().restore(archivados, reasons);
    }

    if (Array.isArray(backup.bloqueados)) {
      useBloqueoStore.getState().restore(backup.bloqueados.filter((x): x is string => typeof x === 'string'));
    }

    if (backup.settings) {
      const s = backup.settings;
      // Una moneda desconocida (backup corrupto, o de una versión futura con
      // una moneda que esta build no tiene) cae al default — mismo criterio
      // que `skin`. Sin este chequeo, `getCurrency(code)!` devuelve
      // `undefined` en runtime y el primer `formatMoney`/`minorFactor` que
      // corra revienta (QA T-213, defecto 1 bloqueante).
      useSettingsStore.getState().setDisplayCurrency(
        esMonedaSoportada(s.displayCurrency) ? s.displayCurrency : DEFAULT_DISPLAY_CURRENCY,
      );
      // Un skin desconocido (backup corrupto, o de una versión futura con un
      // skin que ésta no tiene) cae al skin inicial — mismo criterio que
      // `settingsStore.hydrate()` con un skin guardado inválido.
      useSettingsStore.getState().setSkin(esSkinId(s.skin) ? s.skin : SKIN_INICIAL);
      useSettingsStore.getState().setNotifExpenses(s.notifExpenses);
      useSettingsStore.getState().setNotifDeletions(s.notifDeletions);
      useSettingsStore.getState().setNotifInvites(s.notifInvites);
      useSettingsStore.getState().setNotifSettlements(s.notifSettlements);
      if (esMonedaSoportada(s.lastPersonalCurrency)) {
        useSettingsStore.getState().setLastPersonalCurrency(s.lastPersonalCurrency);
      }
      // Mismo criterio: un idioma inválido no pisa el que ya estaba elegido.
      if (s.language === 'auto' || SUPPORTED_LANGUAGES.includes(s.language as SupportedLanguage)) {
        useLangStore.getState().setLanguage(s.language);
      }
    }

    if (backup.groupKeys?.length) {
      // La clave que ya tengo de un grupo conservado no se toca: adoptar marca
      // el drenaje, y a ése no hay nada que releerle.
      const { getKey, adoptKeys } = useGroupKeyStore.getState();
      adoptKeys(backup.groupKeys.filter(k => !ids.has(k.groupId) || !getKey(k.groupId)));

      const ahora = syncedNow();
      const idsConClave = new Set(backup.groupKeys.map(k => k.groupId));
      for (const g of archivo.groups) {
        // Sin la clave no hay con qué publicar ni descifrar lo que vuelva: no
        // tiene sentido re-entrar a un grupo que se quedó sin canal.
        if (!idsConClave.has(g.id)) continue;
        const local = useGroupStore.getState().getById(g.id);
        if (!local || rosterDe(local.miembros).includes(current!.id)) continue;
        // T-408: si el respaldo me muestra afuera, me sacaron o me fui. El alta es
        // para quien no figura; volver necesita que me sumen de nuevo.
        if (quedeAfuera(local.miembros, [current!.id, ...misIdentidades(), ...(backup.aliases ?? [])])) continue;

        // `at` FRESCO (`ahora`, no el que traía el archivo): el borrado (T-187)
        // pudo haber publicado un `conBaja` más reciente que cualquier timestamp
        // del backup — sin un `at` nuevo, la re-entrada perdería ese merge por
        // LWW y quedaría fantasma para los demás.
        useGroupStore.setState({
          groups: useGroupStore.getState().groups.map(x =>
            x.id === g.id ? conAlta(x, current!.id, ahora) : x),
        });
        // T-299: restaurar un backup republica todo, pero no es una novedad.
        schedulePublish(g.id, 0, { silenciosa: true });
      }
    }

    /**
     * T-213 · contactos + alias — mismo gate que las claves de grupo, y por
     * la misma razón: adoptar el secreto de contacto o los alias de OTRA
     * cuenta activa mezclaría el canal de dos personas distintas.
     */
    if (backup.contacts) {
      // Los contactos sumados después de exportar que están en un grupo
      // conservado siguen: sin ellos su clave pendiente no sale.
      const { peers, cardSent } = backup.contacts;
      const ahora = exportarContactos();
      const siguen = (de: Record<string, unknown>) =>
        Object.fromEntries(Object.entries(de).filter(([id]) => personas.has(id)));
      restaurarContactos({
        ...backup.contacts,
        peers: { ...(siguen(ahora.peers) as typeof peers), ...peers },
        cardSent: { ...(siguen(ahora.cardSent) as typeof cardSent), ...cardSent },
      });
      // Mismo disparo que `schedulePublish` hace para las claves de grupo:
      // sin esto el canal queda restaurado pero mudo hasta el PRÓXIMO
      // arranque de la app (`startRelay` ya llama a `anunciarMiTarjeta` en
      // cada arranque — esto sólo adelanta ese primer aviso a AHORA, para
      // que los contactos vean la tarjeta sin esperar a que se reabra la app).
      void anunciarMiTarjeta();
    }

    if (backup.aliases) {
      // Con grupos conservados, mis identidades de ahora siguen siendo mías en ellos.
      restaurarAlias(ids.size > 0 ? [...aliasPersistidos(), ...backup.aliases] : backup.aliases);
    }
  }

  // El respaldo puede traer un traspaso sin el viejo archivado (T-311). Va al
  // final: ya están el archivado del archivo y mis alias. Antes sale la marca
  // que un traspaso de la 1.0.9 nunca publicó (T-383).
  if (current) {
    if (backup.ownerId !== undefined && esYo(backup.ownerId)) {
      republicarMarcasDeTraspaso(current.id, { trasRestaurar: true });
    }
    archivarTraspasados(current.id);
  }

  // T-313: un respaldo viejo trae el presupuesto como ARS. Va al final, con las
  // preferencias del archivo (si es mío) ya puestas.
  adoptarMonedaDelPresupuesto();
}

/** Conveniencia: parsea desde string y aplica en un paso. */
export function importBackup(raw: string): void {
  applyBackup(parseBackup(raw));
}

/** Nombre de archivo sugerido para el export, con fecha local. */
export function backupFileName(now: number = Date.now()): string {
  const d = new Date(now);
  const p = (n: number) => String(n).padStart(2, '0');
  return `hushsplit-backup-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.hushsplit`;
}
