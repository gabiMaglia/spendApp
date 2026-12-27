import { AppState } from 'react-native';
import type { RecurringExpense } from '@/src/types/models';
import { useAuthStore } from './authStore';
import { flushScopedWrites, intentarVaciado } from './userScope';
import { useGroupStore } from './groupStore';
import { useArchiveStore } from './archiveStore';
import { useExpenseStore } from './expenseStore';
import { usePaymentStore } from './paymentStore';
import { useUserStore } from './userStore';
import { ponerNombreAMisPerfilesViejos } from './misPerfilesViejos';
import { usePersonalStore } from './personalStore';
import { useRecurringStore } from './recurringStore';
import { useCommentStore } from './commentStore';
import { useGroupKeyStore } from './groupKeyStore';
import { purgeMergedScopes } from './accountLink';
import { secretosViejos } from '@/src/sync/contactos/buzonesViejos';
import { adoptarMonedaDelPresupuesto } from '@/src/services/monedaDelPresupuesto';
import { migrarReplicadosUnaVez } from '@/src/services/runMigrateReplicated';
import { startRelay, reiniciarSyncPorCambioDeCuenta } from '@/src/sync/motor/relayEngine';
import { haySesionAnonimaValida } from '@/src/sync/sesion/relaySession';
import { useEntryGateStore } from './entryGateStore';
import { recordError } from '@/src/services/errorLog';
import { anotarProblemaUnaVez } from '@/src/services/recurringProblemLog';
import { materializeRecurring } from '@/src/services/materializeRecurring';
import { estaBloqueado } from '@/src/algorithms/groupExpenseLimit';
import { useSettingsStore } from './settingsStore';
import { useNoticeInboxStore } from './noticeInboxStore';
import { reloadVerdictCache } from '@/src/sync/confianza/verdictCache';
import { reloadAuthorKeys } from '@/src/sync/confianza/authorKeysCache';
import { reloadAuthorRefreshQueue } from '@/src/sync/confianza/authorKeysRefresh';
import { reloadRatchet } from '@/src/sync/confianza/ratchet';
import { reloadRecordHealth } from '@/src/sync/confianza/recordHealthStore';
import { reloadAuthorHealth } from '@/src/sync/confianza/authorHealth';
import { recargarAlias, sembrarAliasDesdeIndice } from './identityAlias';
import { olvidarFallosDeAplicacion } from '@/src/sync/nucleo/drainFailures';
import { olvidarGeneraciones, marcarConTopic } from '@/src/sync/motor/pendingDrain';
import { aplicarReinicioPendienteDeCuenta } from '@/src/sync/sesion/aparatoClonado';
import { olvidarVersionesDePublicacion } from '@/src/sync/motor/publicacionPendiente';
import { trasLaProximaLectura } from '@/src/sync/motor/lecturaTerminada';
import { schedulePublish } from './publicarGrupo';
import { registrarGanchoPostSync, registrarGanchoTrasAplicar } from '@/src/sync/motor/ganchoPostSync';
import { completarSalidasPendientes } from '@/src/services/salirDelGrupo';
import { useBloqueoStore } from './bloqueoStore';
import { archivarTraspasados, republicarMarcasDeTraspaso } from '@/src/services/archivarTraspasados';
import { completarTraspasoCortado } from '@/src/services/recurrentesDelTraspaso';

// T-252: completar las salidas de grupo cuya publicación salió tarde. Se
// registra desde acá y no desde el motor: el motor no puede importar
// `salirDelGrupo` (arrastra `movimientosDerivados` al grafo del cable).
registrarGanchoPostSync(completarSalidasPendientes);
// T-311: tras cada merge, archivar el grupo cuyo traspaso ya llegó entero.
registrarGanchoTrasAplicar(archivarTraspasados);

// (Re)hidrata todos los stores scopeados por cuenta con los datos del usuario
// activo. Con usuario nulo (deslogueado), cada hydrate lee un scope vacío y deja
// el store limpio → ninguna cuenta ve los datos de otra.
function hidratarDatosDeCuentaActiva(): void {
  // T-156: cualquier escritura diferida que haya quedado pendiente (de la
  // cuenta SALIENTE — la clave lleva su uid, capturado al programar, así que
  // esto nunca escribe bajo la cuenta nueva) se vacía YA, antes de hidratar.
  // Sin esto, esa escritura sigue viva en memoria entre cuentas — el mismo
  // hueco de la filtración 4 (T-055), sólo que acá no hay nada que leer mal,
  // hay una escritura que podría quedar pendiente más de la cuenta.
  // T-347: con el disco lleno no puede tirar, o la cuenta entrante se quedaría
  // viendo los datos de la saliente.
  intentarVaciado();

  useGroupStore.getState().hydrate();
  useArchiveStore.getState().hydrate();
  useExpenseStore.getState().hydrate();
  usePaymentStore.getState().hydrate();
  useUserStore.getState().hydrate();
  usePersonalStore.getState().hydrate();
  useRecurringStore.getState().hydrate();
  useCommentStore.getState().hydrate();
  useGroupKeyStore.getState().hydrate();
  useSettingsStore.getState().hydrate();
  // T-313: necesita la moneda de pantalla de ESTA cuenta.
  adoptarMonedaDelPresupuesto();
  useNoticeInboxStore.getState().hydrate();
  useBloqueoStore.getState().hydrate();

  /**
   * Las cachés y la medición de T-041 también son POR CUENTA, y no son stores:
   * viven en variables de módulo con lectura perezosa desde el scope activo.
   * Sin soltarlas acá, una cuenta que entra después de otra en el mismo arranque
   * seguiría leyendo los veredictos, las claves y los contadores de la anterior
   * —y peor, `guardar()` los escribiría bajo el scope de la nueva.
   *
   * Es un hueco que quedó de S3 y S4; cuesta una línea cada uno y dejarlo sería
   * dejar una filtración conocida entre cuentas.
   *
   * `authorHealth` es de ADR-004, no de T-041, y por eso se le había escapado a
   * la revisión que cerró los otros cuatro: la medición de la fase B tenía el
   * mismo agujero. Lo encontró el guard ampliado de T-055, que es exactamente
   * para lo que existe.
   */
  reloadVerdictCache();
  reloadAuthorKeys();
  reloadAuthorRefreshQueue();
  reloadRatchet();
  reloadRecordHealth();
  reloadAuthorHealth();
  // Los intentos de drenaje (T-146) son por topic, y los topics son por
  // cuenta: mismo hueco que los de arriba si no se sueltan acá.
  olvidarFallosDeAplicacion();
  // Las generaciones de "pendiente de drenaje" (T-191, hallazgo M3) son por
  // groupId, y los grupos son por cuenta: mismo motivo.
  olvidarGeneraciones();
  olvidarVersionesDePublicacion();

  /**
   * Las identidades viejas de esta cuenta (T-048). Mismo motivo que las de
   * arriba: la caché es por cuenta y heredarla sería adueñarse de los registros
   * de la anterior.
   *
   * La siembra corre DESPUÉS de soltar la caché y ANTES de que los stores se
   * usen: es para quien enlazó cuentas antes de que T-048 existiera, a quien
   * `mergeAccounts` ya no le va a volver a correr. Es idempotente y sólo
   * escribe si encontró algo.
   */
  recargarAlias();
  sembrarAliasDesdeIndice();

  // Repara los traspasos hechos hasta la 1.0.9 (T-311). Antes que los
  // recurrentes, para que ninguno materialice en un grupo ya traspasado.
  const yo = useAuthStore.getState().currentUser?.id;
  if (yo) {
    try {
      republicarMarcasDeTraspaso(yo);
      archivarTraspasados(yo);
      // Un traspaso cortado a mitad de guardar (T-352).
      completarTraspasoCortado();
    } catch (e) {
      recordError({ message: `reparar traspasos: ${(e as Error)?.message ?? 'error'}`, stack: (e as Error)?.stack, fatal: false, screen: 'session' });
    }
  }

  // Con los datos de la cuenta ya cargados, se materializan los gastos
  // recurrentes vencidos. Va acá y no en el arranque de la app porque depende
  // de QUÉ cuenta está activa: cada una tiene sus propias plantillas.
  // Pase lo que pase con los recurrentes, el arranque sigue: si esto cortaba
  // acá, la app dejaba de sincronizar en cada apertura, en silencio (T-251).
  try {
    applyDueRecurring();
  } catch (e) {
    recordError({ message: `applyDueRecurring: ${(e as Error)?.message ?? 'error'}`, stack: (e as Error)?.stack, fatal: false, screen: 'session' });
  }

  // Migración one-shot de las réplicas de grupo (ADR-006). Va DESPUÉS de que
  // los stores hidrataron: necesita los gastos y los movimientos ya cargados.
  migrarReplicadosUnaVez();

  // Limpieza tardía de scopes fusionados que ya pasaron el período de gracia.
  // Antes se copian los secretos de contacto que viven en ellos (T-353).
  secretosViejos();
  purgeMergedScopes();
}

export function rehydrateForActiveUser(): void {
  hidratarDatosDeCuentaActiva();

  // T-250: si el aparato resultó ser un clon, los grupos de esta cuenta se
  // marcan pendientes de drenaje ANTES de que el relay pueda publicar.
  void aplicarReinicioPendienteDeCuenta();

  // Sync en tiempo real de la cuenta activa: se suscribe a los grupos con clave
  // y drena lo que quedó encolado mientras la app estuvo cerrada. Va acá y no
  // en el arranque global porque los grupos y sus claves son POR CUENTA.
  //
  // `startRelay(true)` — BUG (T-147 post-merge): éste es el ÚNICO llamador que
  // corre exactamente en un momento de entrada (hidratación inicial con
  // sesión persistida, login real, cambio de cuenta) — el único que el PO
  // autorizó a mostrar captcha. Cualquier otro `startRelay()` en el resto del
  // código usa el default seguro (`false`).
  void startRelay(true);

  // El usuario logueado debe estar en SUS propios contactos. Se hace acá (no en
  // authStore.setUser) para que corra DESPUÉS de que el scope ya cambió al nuevo
  // usuario, y así se persista en el namespace correcto.
  const user = useAuthStore.getState().currentUser;
  if (user) useUserStore.getState().addOrUpdateUser(user);
}

/**
 * T-253: tras fusionar OTRA cuenta (el invitado) dentro de la cuenta ACTIVA.
 * `mergeAccounts` escribe directo en MMKV; los stores en memoria siguen con la
 * versión previa a la fusión y el próximo guardado de cualquiera la pisaría
 * (y a los 30 días `purgeMergedScopes` borra el origen: pérdida definitiva).
 * Se rehidrata con la misma ruta que un login, pero SIN `startRelay(true)`: no
 * es un momento de entrada, así que nada de captcha. Los grupos adoptados se
 * marcan para drenar su buzón antes de publicar.
 */
export function rehidratarTrasFusion(cuentaDestino: string): void {
  if (useAuthStore.getState().currentUser?.id !== cuentaDestino) return;
  hidratarDatosDeCuentaActiva();
  const user = useAuthStore.getState().currentUser;
  if (user) useUserStore.getState().addOrUpdateUser(user);
  void marcarConTopic(useGroupKeyStore.getState().keys.map(k => k.groupId));
  ponerNombreAMisPerfilesViejos();
  void startRelay();
}

// Suscribe la re-hidratación a los cambios de cuenta activa (login / logout /
// switch). Devuelve el unsubscribe. Se engancha una vez en el root layout.
export function subscribeSessionRehydrate(): () => void {
  let prevId = useAuthStore.getState().currentUser?.id ?? null;
  /**
   * Verificador (§Simplificación, R1): esta función se suscribe ANTES de que
   * `hydrate()` cargue la sesión persistida (`app/_layout.tsx`: la
   * suscripción es síncrona, `hydrate()` corre después, adentro del IIFE
   * async que espera `bootstrapSecureStorage`). Con `prevId` fijado en ese
   * momento —siempre `null`, el default de `authStore` antes de hidratar—,
   * la PRIMERA vez que `hydrate()` carga a un usuario que YA estaba
   * persistido, `nextId !== prevId` se leía como un cambio de cuenta real:
   * cortaba el motor, vaciaba la cola y forzaba una sesión anónima NUEVA del
   * buzón (captcha de nuevo) en cada arranque en frío, aunque fuera el mismo
   * usuario de siempre.
   *
   * La primera vez que este listener corre —cualquiera sea el cambio— es
   * SIEMPRE esa hidratación inicial: nada más puede escribir `currentUser`
   * antes (el guard de `isLoading` no deja llegar a ninguna pantalla que
   * loguee o desloguee hasta que `hydrate()` termine). Por eso nunca cuenta
   * como cambio de cuenta — se marca antes de mirar `nextId`, no después,
   * para que un arranque SIN usuario persistido (`null → null`, que ni
   * siquiera entra al `if` de abajo) también consuma la marca.
   */
  let hidratacionInicialPendiente = true;
  const soltarVuelta = generarAlVolver();
  const soltarAuth = useAuthStore.subscribe((state) => {
    const esHidratacionInicial = hidratacionInicialPendiente;
    hidratacionInicialPendiente = false;
    const nextId = state.currentUser?.id ?? null;
    if (nextId !== prevId) {
      prevId = nextId;
      // T-147 (punto 4, simplificación): cambio de cuenta o logout — antes de
      // rehidratar los datos de la cuenta nueva, se corta el motor de sync,
      // se vacía todo lo diferido (cola + debounce de publish) y se fuerza
      // una sesión anónima nueva para el buzón. Ver `reiniciarSyncPorCambioDeCuenta`.
      // Nunca en la hidratación inicial (arriba) — ahí no hubo ningún cambio
      // de cuenta, sólo se está terminando de cargar la sesión persistida.
      if (!esHidratacionInicial) reiniciarSyncPorCambioDeCuenta();
      rehydrateForActiveUser();

      /**
       * T-147 (fila 9c/9e, decisión del PO 2026-09-27): sólo la hidratación
       * inicial —con usuario— necesita este chequeo. Un cambio de cuenta
       * REAL (login/invitado/switch) ya pidió la verificación desde donde
       * el usuario lo disparó (`app/auth/index.tsx`), ANTES de `setUser` —
       * y además acaba de purgar la sesión del buzón anterior dos líneas
       * arriba, así que un chequeo acá siempre daría "no hay sesión" de
       * balde.
       *
       * `chequear()` se marca YA, en el mismo tick síncrono que
       * `currentUser` — antes de que `AuthGuard` llegue a decidir a dónde
       * navegar — para que nunca haya un instante en el que el gate diga
       * "ninguna" (que `AuthGuard` lee como "andá a tabs") mientras el
       * chequeo real (asincrónico, `getSession()`) todavía no contestó.
       */
      if (esHidratacionInicial && nextId) {
        useEntryGateStore.getState().chequear();
        void haySesionAnonimaValida()
          .then(yaValida => {
            if (yaValida) useEntryGateStore.getState().marcarLista();
            else useEntryGateStore.getState().pedirVerificacion();
          })
          // Un rechazo inesperado (no debería pasar: `haySesionAnonimaValida`
          // ya atrapa el error de `getSession()`) no puede dejar el gate
          // pegado en 'chequeando' para siempre — eso trabaría a quien
          // ACTUALIZA en la pantalla de login sin salida. Peor caso: una
          // verificación de más.
          .catch(() => useEntryGateStore.getState().pedirVerificacion());
      }
    }
  });
  return () => { soltarVuelta(); soltarAuth(); };
}

function rostersVigentes(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const g of useGroupStore.getState().groups) out[g.id] = g.memberIds;
  return out;
}

let diaMaterializado = '';
const diaDe = (ms: number) => new Date(ms).toDateString();

/**
 * La app puede quedar días en memoria: lo vencido desde entonces se genera al
 * volver (T-387). Una vez por día, así volver a cada rato no recorre nada.
 * `true` si creó algo.
 */
export function ponerRecurrentesAlDia(): boolean {
  if (!useAuthStore.getState().currentUser || diaDe(Date.now()) === diaMaterializado) return false;
  try {
    return applyDueRecurring();
  } catch (e) {
    recordError({ message: `applyDueRecurring al volver: ${(e as Error)?.message ?? 'error'}`, stack: (e as Error)?.stack, fatal: false, screen: 'session' });
    return false;
  }
}

/**
 * Espera la lectura del buzón: ahí puede venir un traspaso o la cuota que ya
 * generó otro.
 */
function generarAlVolver(): () => void {
  let cancelar = () => {};
  const sub = AppState.addEventListener('change', estado => {
    if (estado !== 'active') return;
    cancelar();
    cancelar = trasLaProximaLectura(() => { ponerRecurrentesAlDia(); });
  });
  return () => { cancelar(); sub.remove(); };
}

/** Las plantillas que hoy pueden generar. */
function queGeneran(templates: RecurringExpense[], sinTope?: string): RecurringExpense[] {
  // Una plantilla que apunta a un grupo archivado (incluido el archivado
  // irrevocable por límite, T-058) no puede seguir generando gastos: no hay
  // pantalla que la deje escribir ahí, y sin este filtro esta vía —que no pasa
  // por ninguna pantalla— la esquivaba sola, en cada apertura de la app.
  // `groupId === ''` es un recurrente PERSONAL (T-116): no depende de ningún
  // grupo, así que el archivado de grupos no lo afecta.
  const isArchived = useArchiveStore.getState().isArchived;
  // Un grupo borrado tampoco (PLA-8). No avanza la plantilla: si el grupo
  // vuelve a estar vivo, se ponen al día las cuotas pendientes.
  const borrados = new Set(useGroupStore.getState().groups.filter(g => g.isDeleted).map(g => g.id));
  // Uno lleno tampoco (T-369): queda igual que llenado a mano, sin archivar, y
  // al bajar del tope se pone al día.
  const gastos = useExpenseStore.getState().expenses;
  const lleno = (groupId: string) => groupId !== sinTope
    && estaBloqueado(gastos.filter(e => e.groupId === groupId && !e.isDeleted).length);
  return templates.filter(t =>
    t.groupId === '' || (!isArchived(t.groupId) && !borrados.has(t.groupId) && !lleno(t.groupId)));
}

/**
 * ¿Frenar esta plantilla va a cargar cuotas vencidas? Mismas reglas que
 * `applyDueRecurring`, sin escribir nada.
 */
export function cargariaVencidas(plantilla: RecurringExpense): boolean {
  const r = materializeRecurring(queGeneran([plantilla], plantilla.groupId), Date.now(), rostersVigentes());
  const hay = new Set([
    ...useExpenseStore.getState().expenses.map(e => e.id),
    ...usePersonalStore.getState().entries.map(e => e.id),
  ]);
  return [...r.expenses, ...r.personalEntries].some(e => !hay.has(e.id));
}

/**
 * Materializa los gastos recurrentes vencidos de la cuenta activa.
 *
 * No hay servidor ni tarea de fondo: esto corre al abrir la app, al cambiar de
 * cuenta y al volver a ella otro día. Es idempotente (cada plantilla recuerda su último vencimiento), así
 * que llamarlo de más no duplica nada.
 *
 * `sinTope`: el grupo al que no le corre el tope de gastos, porque se está por
 * traspasar o por frenar una de sus plantillas.
 */
export function applyDueRecurring(now: number = Date.now(), sinTope?: string): boolean {
  const templates = useRecurringStore.getState().recurring;
  if (templates.length === 0) return false;
  diaMaterializado = diaDe(Date.now());

  const templatesActivas = queGeneran(templates, sinTope);

  const { expenses, personalEntries, updatedTemplates, problems } = materializeRecurring(templatesActivas, now, rostersVigentes());
  for (const p of problems) anotarProblemaUnaVez(p);

  // mergeXxx en vez de addXxx: los ids son deterministas, así que si el gasto
  // ya llegó por sync P2P desde el otro device, se colapsa en vez de duplicar.
  if (expenses.length > 0) useExpenseStore.getState().mergeExpenses(expenses);
  if (personalEntries.length > 0) usePersonalStore.getState().mergeEntries(personalEntries);

  // Las cuotas van al disco ANTES que la marca de «ya generada» (T-366): con un
  // corte en el medio se vuelven a generar, con el mismo id, en vez de perderse.
  if (updatedTemplates.length > 0) flushScopedWrites();

  for (const t of updatedTemplates) {
    useRecurringStore.getState().updateRecurring(t.id, { lastMaterializedAt: t.lastMaterializedAt });
  }
  // Se publica ya (T-396): si el grupo estaba traspasado sin que este teléfono
  // lo supiera, después queda archivado y la cuota no salía nunca.
  for (const id of new Set(expenses.map(e => e.groupId))) schedulePublish(id, undefined, { silenciosa: true });
  return expenses.length + personalEntries.length > 0;
}
