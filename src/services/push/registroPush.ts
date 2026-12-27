/**
 * Registro de push sin contenido (T-299, ADR-018). Lógica pura, con las
 * dependencias inyectadas: el cableado a expo-notifications, SecureStore y
 * Supabase vive en `iniciarPush.ts` / `pushNativo.ts` / `pushPorRpc.ts`.
 *
 * El alta es DECLARATIVA: el servidor deja exactamente el conjunto de topics
 * que se le manda. Por eso este módulo sólo decide CUÁNDO volver a declarar y
 * cuándo callarse — no hay "agregar topic" ni "quitar topic".
 */

/** El servidor rechaza más de 64 topics por token (`22023`). */
export const TOPE_TOPICS = 64;
/** Tope duro del servidor: 30 altas/h por uid. Se deja un margen de 2. */
const ALTAS_POR_HORA = 28;
const HORA_MS = 3_600_000;
/** El alta vence a los 30 días; se refresca bien antes. */
const REFRESCO_MS = 7 * 24 * HORA_MS;
const ESPERA_ANTES_DE_REGISTRAR_MS = 2_000;
/** Espera creciente ante un fallo de red; agotada, se espera al próximo disparo. */
const REINTENTOS_MS = [30_000, 120_000, 480_000];
const REINTENTOS_BAJA_MS = [0, 400, 1_200];
/** Ningún paso puede dejar la fila trabada: la baja espera su turno en ella. */
const TOPE_PASO_MS = 15_000;

function conTope<T>(p: Promise<T>, alLlegarTarde?: (v: T) => void): Promise<T> {
  return new Promise<T>((resolver, rechazar) => {
    let vencido = false;
    const reloj = setTimeout(() => { vencido = true; rechazar(new Error('tope')); }, TOPE_PASO_MS);
    p.then(
      v => { clearTimeout(reloj); if (vencido) alLlegarTarde?.(v); else resolver(v); },
      e => { clearTimeout(reloj); rechazar(e); },
    );
  });
}

export type Idioma = 'es' | 'en' | 'pt';

export type ResultadoRpc = { ok: true } | { ok: false; code?: string; mensaje?: string };

export type DepsRegistroPush = {
  relayConfigurado: () => boolean;
  /** Hay un usuario (cuenta o invitado) en la app. */
  haySesionDeApp: () => boolean;
  /** `false` mientras no se sabe todavía si hay usuario (arranque). */
  sesionCargada: () => boolean;
  permiso: () => Promise<boolean>;
  tokenExpo: () => Promise<string | null>;
  /** Topics de los grupos que este teléfono sincroniza. */
  topics: () => Promise<string[]>;
  idioma: () => Idioma;
  secreto: () => Promise<string | null>;
  registrar: (a: { secreto: string; token: string; topics: string[]; lang: Idioma }) => Promise<ResultadoRpc>;
  desregistrar: (secreto: string) => Promise<ResultadoRpc>;
  ahora: () => number;
  /** ¿Quedó algo registrado en el servidor por este aparato? Persistente. */
  hayRegistro: { leer: () => boolean; escribir: (b: boolean) => void };
};

/** El servidor no tiene la función, o no deja correrla sin cuenta: insistir solo no sirve. */
const bajaSinSalida = (c?: string) => c === 'PGRST202' || c === '42501';

/** Parámetros inválidos, sin sesión o servidor sin la función (PGRST202): reintentar no lo arregla. */
const esDefinitivo = (c?: string) => c === '22023' || c === '28000' || c === 'PGRST202';

export function crearRegistradorPush(deps: DepsRegistroPush) {
  let ultimaFirma: string | null = null;
  let ultimoOk = 0;
  let firmaRechazada: string | null = null;
  const altas: number[] = [];
  let reintentos = 0;
  let epoca = 0;
  let cadena: Promise<void> = Promise.resolve();
  let timerDebounce: ReturnType<typeof setTimeout> | null = null;
  let timerReintento: ReturnType<typeof setTimeout> | null = null;
  let timerTope: ReturnType<typeof setTimeout> | null = null;
  let timerBaja: ReturnType<typeof setTimeout> | null = null;
  let reintentosBaja = 0;
  /** Altas que el servidor confirmó, y respuestas que llegaron ya vencidas. */
  let altasOk = 0;
  let tardias = 0;

  const limpiarTimers = () => {
    for (const t of [timerDebounce, timerReintento, timerTope, timerBaja]) if (t) clearTimeout(t);
    timerDebounce = timerReintento = timerTope = timerBaja = null;
  };

  /**
   * El servidor aplicó algo que ya se había dado por perdido, quizá encima de
   * un pedido posterior: se olvida lo declarado y se vuelve a reconciliar.
   */
  function llegoTarde(op: 'alta' | 'baja', r: ResultadoRpc): void {
    if (!r.ok) return;
    if (op === 'alta') deps.hayRegistro.escribir(true);
    tardias++;
    ultimaFirma = null;
    registrador.pedir();
  }

  const fallo = (): ResultadoRpc => ({ ok: false });
  const registrar = (a: Parameters<DepsRegistroPush['registrar']>[0]) =>
    conTope(deps.registrar(a), r => llegoTarde('alta', r)).catch(fallo);
  const desregistrar = (secreto: string) =>
    conTope(deps.desregistrar(secreto), r => llegoTarde('baja', r)).catch(fallo);
  const leerSecreto = () => conTope(deps.secreto());

  /** Sin red puede tardar lo que sea: se repite el último plazo hasta que salga. */
  function programarBaja(code?: string): void {
    if (timerBaja || bajaSinSalida(code)) return;
    const espera = REINTENTOS_MS[Math.min(reintentosBaja++, REINTENTOS_MS.length - 1)]!;
    timerBaja = setTimeout(() => {
      timerBaja = null;
      cadena = cadena.then(bajaPendiente).catch(() => undefined);
    }, espera);
  }

  /**
   * Se cerró sesión y la baja no llegó (la marca sigue puesta). Sólo corre sin
   * usuario: el alta del que entre después reemplaza el registro entero.
   */
  async function bajaPendiente(): Promise<void> {
    const mi = epoca;
    const pendiente = () => mi === epoca && deps.sesionCargada() && !deps.haySesionDeApp()
      && deps.hayRegistro.leer();
    if (!pendiente()) return;
    const secreto = await leerSecreto();
    if (!secreto || !pendiente()) return;
    const r = await desregistrar(secreto);
    if (!r.ok) return programarBaja(r.code);
    deps.hayRegistro.escribir(false);
    ultimaFirma = null;
  }

  async function darDeBajaSiHaceFalta(secreto: string, mi: number): Promise<void> {
    if (!deps.hayRegistro.leer() || mi !== epoca) return;
    const r = await desregistrar(secreto);
    if (r.ok) { deps.hayRegistro.escribir(false); ultimaFirma = null; }
  }

  async function bajaExplicita(habiaUsuario: boolean): Promise<void> {
    if (!deps.hayRegistro.leer()) return;
    const secreto = await leerSecreto();
    if (!secreto) return;
    let code: string | undefined;
    for (const espera of REINTENTOS_BAJA_MS) {
      if (espera) await new Promise<void>(r => setTimeout(r, espera));
      // Entró alguien mientras se insistía: su alta reemplaza este registro.
      if (!habiaUsuario && deps.haySesionDeApp()) return;
      const r = await desregistrar(secreto);
      if (r.ok) { deps.hayRegistro.escribir(false); return; }
      code = r.code;
      if (esDefinitivo(code)) break;
    }
    programarBaja(code);
  }

  async function reconciliar(mi: number): Promise<void> {
    if (mi !== epoca) return;
    if (!deps.relayConfigurado()) return;
    if (!deps.haySesionDeApp()) return bajaPendiente();
    const secreto = await leerSecreto();
    if (!secreto || mi !== epoca) return;

    if (!(await conTope(deps.permiso()))) return darDeBajaSiHaceFalta(secreto, mi);

    let token: string | null = null;
    try { token = await conTope(deps.tokenExpo()); } catch { token = null; }
    // Sin token no se sabe nada del servidor: no se da de baja ni se registra.
    if (!token || mi !== epoca) return;

    const topics = [...new Set(await conTope(deps.topics()))].sort().slice(0, TOPE_TOPICS);
    if (topics.length === 0) return darDeBajaSiHaceFalta(secreto, mi);

    const lang = deps.idioma();
    const firma = JSON.stringify([token, topics, lang]);
    if (firma === firmaRechazada) return;
    if (firma === ultimaFirma && deps.ahora() - ultimoOk < REFRESCO_MS) return;
    if (mi !== epoca) return;

    const ahora = deps.ahora();
    while (altas.length && ahora - altas[0]! >= HORA_MS) altas.shift();
    if (altas.length >= ALTAS_POR_HORA) {
      if (!timerTope) {
        timerTope = setTimeout(() => { timerTope = null; registrador.pedir(); }, altas[0]! + HORA_MS - ahora + 1_000);
      }
      return;
    }
    altas.push(ahora);

    const tardiasAntes = tardias;
    const r = await registrar({ secreto, token, topics, lang });
    // Quedó en el servidor aunque la época haya cambiado: la baja que espera
    // turno tiene que verlo.
    if (r.ok) { altasOk++; deps.hayRegistro.escribir(true); }
    if (mi !== epoca) return;
    if (r.ok) {
      reintentos = 0;
      // Si mientras tanto entró una respuesta vencida, pudo aplicarse encima
      // de ésta: no se da por declarado.
      if (tardias === tardiasAntes) { ultimaFirma = firma; ultimoOk = deps.ahora(); }
      return;
    }
    // 22023: el servidor no acepta ESTE estado; repetirlo es un loop.
    if (r.code === '22023') { firmaRechazada = firma; return; }
    if (esDefinitivo(r.code)) return; // 28000: se reintenta con el próximo disparo
    if (reintentos < REINTENTOS_MS.length && !timerReintento) {
      const espera = REINTENTOS_MS[reintentos++]!;
      timerReintento = setTimeout(() => { timerReintento = null; void registrador.sincronizar(); }, espera);
    }
  }

  const registrador = {
    /** Reconcilia ya; las llamadas se serializan y nunca lanzan. */
    sincronizar(): Promise<void> {
      // La época se toma al PEDIR, no al correr: una baja posterior invalida lo que ya estaba en cola.
      const mi = epoca;
      cadena = cadena.then(() => reconciliar(mi)).catch(() => undefined);
      return cadena;
    },

    /** Pide reconciliar con debounce: una ráfaga de cambios es un solo registro. */
    pedir(): void {
      if (timerDebounce) clearTimeout(timerDebounce);
      timerDebounce = setTimeout(() => { timerDebounce = null; void registrador.sincronizar(); },
        ESPERA_ANTES_DE_REGISTRAR_MS);
    },

    /**
     * Baja explícita (logout, borrar cuenta). Sale ya, sin esperar turno: sin
     * el SQL 015 sólo entra con la sesión del buzón viva, y quien llama la
     * cierra a los pocos segundos. Si había un alta en vuelo se repite detrás
     * de ella en la fila.
     */
    darDeBaja(): Promise<void> {
      epoca++;
      limpiarTimers();
      ultimaFirma = null; firmaRechazada = null; reintentos = 0; reintentosBaja = 0;
      // Se mira al PEDIR: al llegar el turno puede haber entrado otra cuenta.
      const habiaUsuario = deps.haySesionDeApp();
      const altasAntes = altasOk;
      const ya = bajaExplicita(habiaUsuario).catch(() => undefined);
      cadena = cadena
        .then(() => ya)
        .then(() => (altasOk === altasAntes ? undefined : bajaExplicita(habiaUsuario)))
        .catch(() => undefined);
      return cadena;
    },

    /** Corta todo lo agendado (tests, desmontaje). */
    detener(): void { epoca++; limpiarTimers(); },
  };
  return registrador;
}

export type RegistradorPush = ReturnType<typeof crearRegistradorPush>;
