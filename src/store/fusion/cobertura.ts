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
  'store/identityAlias':  'aparte · mergeAlias (alias_v1: unión de los alias del origen MÁS el id del origen, bajo el scope destino). Es lo que hace el alias transitivo A→B→C; sin la unión, la primera identidad se pierde en la segunda fusión. `alias_enlazados_v1` (T-415) se une igual.',
  'sync/motor/pendingDrain': 'aparte · mergePendingDrain (pending_drain_v1: UNIÓN de las marcas de las dos cuentas). Unir es el lado seguro: heredar una marca de más cuesta un drenaje; perder una deja publicar un grupo heredado sin leer su buzón, que es el defecto de T-089. (T-206-A: mudanza)',
  'sync/motor/publicacionPendiente': 'aparte · mergePendingDrain con otra clave (pending_publish_v1 y pending_exit_v1: UNIÓN). Unir es el lado seguro: una marca de más cuesta una publicación redundante; perder una deja un cambio local sin publicar para siempre. (T-252)',
  'sync/contactos/llegadas':    'aparte · mergeLlegadas (group_arrivals_v1: unión por grupo; vale lo que pida cualquiera de las dos y el sello más nuevo). La marca de releer de un reingreso no se rearma sola. (T-407)',
  'sync/contactos/contactPeers': 'aparte · mergeContactPeers (contact_peers_v1: unión por userId, el destino gana campo por campo). El secreto propio y el acuse de tarjeta NO se fusionan — ver el docblock de mergeContactPeers. (T-206-A: mudanza)',
  'store/entregasStore':  'aparte · mergeInviteList sin vencimiento (entregas_v1: unión por token y teléfono, T-420; la clave pendiente y la wrap ya vista siguen a la persona — T-356)',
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
  'sync/contactos/buzonesViejos':
    'contact_secrets_viejos_v1: se arma solo, al leerlo, desde los scopes de mis identidades viejas (T-353). Fusionarlo sería copiarlo dos veces; la purga y el borrado de cuenta lo barren por sufijo.',
  'store/misPerfilesViejos':
    'perfiles_viejos_v1: qué grupos ya revisé y qué vi llegar de mis perfiles (T-338). Sin heredarlo, cada grupo se revisa una vez más, que es lo que hace falta tras enlazar.',
  'services/archivarTraspasados':
    'Qué marcas de traspaso ya publiqué (T-311, T-383), no data del usuario. Perderla al fusionar sólo hace que se publiquen una vez más.',
  'services/recurrentesDelTraspaso':
    'Diario de un traspaso en curso (T-352): se vacía al terminar y, si la app se cortó, se completa al rehidratar la cuenta que lo escribió. La lista de traspasos y los avisos descartados (T-396) sólo deciden un aviso de este teléfono. No es data del usuario.',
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
  'sync/motor/fallosPersistidos':
    'apply_failed_v1 (T-404): cuántas aperturas falló cada rebanada de ESTA lectura del buzón. No es data: la cuenta destino relee lo suyo con su propio cupo, y perderla sólo cuesta tres intentos más.',
  'sync/motor/cursor':
    'Hasta dónde leyó cada cuenta cada buzón (T-315). Posición de lectura, no data del usuario: sin ella se relee desde cero (idempotente). Heredar la de otra cuenta es el defecto que cierra T-315.',
  'sync/adaptadores/hushsplit/almacen':
    'Puerto `almacen` (T-191) que el núcleo de rebanadas usa para el ledger de "qué cubo publiqué con qué digest" y "qué rebanada apliqué" (`sliceLedger`/`appliedSlices`, Tasks 2-3). Es exactamente el mismo tipo de dato que `sliceRenewal.ts` (no scopeado) ya guarda para las fotos: un caché de "¿ya lo mandé/apliqué?". Perderlo es el camino explícito del alta (spec §2.2, §7 C5): sin ledger se republica el campo entero una vez, y sin `appliedSlices` un manifiesto que declara más de lo aplicado dispara como mucho UNA relectura acotada (C6). Heredar el de otra cuenta sería activamente peor — declararía cubos de OTRO grupo/dispositivo como ya publicados o ya aplicados. (T-206-A: mudanza)',
};
