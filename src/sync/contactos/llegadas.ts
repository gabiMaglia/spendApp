/**
 * Grupos cuya clave ya está y todavía no se ven (T-360): la primera bajada
 * puede fallar o no traer nada. Se anotan acá y se reintentan en cada lectura
 * de contactos (arranque, reconexión, poll). Entran por contacto o por link.
 */
import { createSecureStorage } from '@/src/utils/secureStorage';
import { readScoped, writeScoped, activeUserId } from '@/src/store/userScope';
import { esYo } from '@/src/store/identityAlias';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { miBajaEn } from '@/src/sync/invitaciones/miBaja';
import { claveLocalVinoDeContacto, olvidarOfertas } from '@/src/sync/invitaciones/groupKeyOffers';
import { marcarConTopic, limpiarPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import { salidasPendientes } from '@/src/sync/motor/publicacionPendiente';
import { borrarCopiaDeGrupo } from '@/src/services/borrarCopiaDeGrupo';

const storage = createSecureStorage('groupkeys');
const K_LLEGADAS = 'group_arrivals_v1';

const ESPERA_INICIAL_MS = 60_000;
const ESPERA_MAXIMA_MS = 6 * 60 * 60 * 1000;
/** El buzón guarda 30 días: leerlo vacío todo ese tiempo es que nadie publica. */
const PLAZO_MS = 30 * 24 * 60 * 60 * 1000;
/** Lo más que cuenta para el plazo entre dos lecturas: el reloj puede saltar. */
const PASO_MAXIMO_MS = 7 * 24 * 60 * 60 * 1000;

type Llegada = {
  /** El grupo ya estaba en el teléfono: no se borra pase lo que pase. */
  copia: boolean;
  /** Vino por contacto: se avisa al llegar y se puede deshacer. */
  avisar: boolean;
  proximo: number;
  espera: number;
  /** Tiempo acumulado sin que las lecturas lo traigan, y la última de ellas. */
  vacio?: number;
  ultima?: number;
  /** De un link y pasado el plazo: no se pide más. */
  abandonada?: boolean;
  /** Reingreso: releer el buzón desde cero antes de publicar nada. */
  releer?: boolean;
  /**
   * T-382: la anotó quien vuelve, sin entrega ni reenvío que digan que me
   * sumaron. Leído hasta el final y sigo afuera, no se baja más.
   */
  porMiCuenta?: boolean;
  /** T-394: mi baja cuando se anotó. Una posterior anula la llegada. */
  baja?: number;
};

export type GrupoLlegado = { groupId: string; avisar: boolean };

function leer(): Record<string, Llegada> {
  try {
    const v = JSON.parse(readScoped(storage, K_LLEGADAS) ?? '{}') as unknown;
    return v && typeof v === 'object' ? (v as Record<string, Llegada>) : {};
  } catch {
    return {};
  }
}

/** Relee antes de escribir: dos lecturas de contactos pueden pisarse. */
function guardar(groupId: string, llegada: Llegada | undefined): void {
  const lista = leer();
  if (llegada) lista[groupId] = llegada;
  else delete lista[groupId];
  writeScoped(storage, K_LLEGADAS, JSON.stringify(lista));
}

const bajaDe = (groupId: string) => miBajaEn(useGroupStore.getState().getById(groupId));

const nueva = (groupId: string, copia: boolean, avisar: boolean): Llegada =>
  ({ copia, avisar, proximo: 0, espera: 0, baja: bajaDe(groupId) });

/** Claves recién adoptadas. Se anotan antes de bajar, por si la app se cierra. */
export function anotarLlegadas(groupIds: string[]): void {
  for (const id of groupIds) guardar(id, nueva(id, Boolean(useGroupStore.getState().getById(id)), true));
}

/**
 * La misma clave otra vez: quien la manda me cuenta adentro. Si mi copia me da
 * por fuera (me sacaron y me volvieron a sumar, T-365) se relee el grupo.
 */
export function anotarReenvios(groupIds: string[]): void {
  const saliendo = salidasPendientes();
  for (const id of groupIds) {
    const previa = leer()[id];
    if (previa) {
      guardar(id, {
        ...previa, proximo: 0, espera: 0, vacio: undefined, ultima: undefined, abandonada: false,
        porMiCuenta: false, baja: bajaDe(id),
      });
    } else if (meFui(id) && !saliendo.includes(id)) {
      guardar(id, { ...nueva(id, true, true), releer: true });
    }
  }
}

/**
 * Un link acaba de meterme (T-382). Con copia mía (me habían sacado) hay que
 * releer desde cero; queda anotado antes, por si la app se cierra.
 */
export async function anotarEntradaPorLink(groupId: string): Promise<void> {
  const copia = Boolean(useGroupStore.getState().getById(groupId));
  guardar(groupId, { ...nueva(groupId, copia, false), releer: copia });
  // Ya, y no sólo al reintentar: quien llama baja el grupo enseguida.
  if (copia) await marcarConTopic([groupId]);
}

/**
 * Con un link en la mano y sin noticias de quien invita (T-382): se lee ya y,
 * si la lectura no llega al final, se reintenta con las demás llegadas.
 */
export async function releerPorMiCuenta(groupId: string): Promise<void> {
  const previa = leer()[groupId];
  await anotarEntradaPorLink(groupId);
  const anotada = leer()[groupId];
  // Una que espera por una entrega de A no se rebaja.
  const llegada = { ...anotada, porMiCuenta: !previa || Boolean(previa.porMiCuenta) };
  guardar(groupId, llegada);
  await recibir(activeUserId(), groupId, llegada);
}

/**
 * Un respaldo acaba de traer estos grupos: ya no son algo recién bajado que se
 * pueda descartar. Se siguen reintentando.
 */
export function conservarCopias(groupIds: string[]): void {
  for (const id of groupIds) {
    const previa = leer()[id];
    if (previa) guardar(id, { ...previa, copia: true, proximo: 0 });
  }
}

/** Claves sin grupo: lo que quedó así antes de que esto se anotara. */
function anotarSueltas(): void {
  const lista = leer();
  for (const { groupId } of useGroupKeyStore.getState().keys) {
    if (lista[groupId] || useGroupStore.getState().getById(groupId)) continue;
    guardar(groupId, nueva(groupId, false, claveLocalVinoDeContacto(groupId)));
  }
}

/**
 * ¿El grupo me da por fuera? La fecha del alta y de la baja ya las resolvió el
 * merge del roster: una clave reenviada no lo cambia, un alta nueva sí.
 */
export function meFui(groupId: string): boolean {
  const mias = Object.entries(useGroupStore.getState().getById(groupId)?.miembros ?? {})
    .filter(([id]) => esYo(id));
  return mias.some(([, m]) => m.estado === 'out') && !mias.some(([, m]) => m.estado === 'in');
}

/** Baja lo anotado y devuelve los grupos en los que acabo de entrar. */
export async function recibirPendientes(cuenta: string | null): Promise<GrupoLlegado[]> {
  if (activeUserId() !== cuenta) return [];
  anotarSueltas();

  const entraron: GrupoLlegado[] = [];
  for (const [groupId, llegada] of Object.entries(leer())) {
    if (activeUserId() !== cuenta) break;
    if (!toca(llegada)) continue;
    if (await recibir(cuenta, groupId, llegada)) entraron.push({ groupId, avisar: llegada.avisar });
  }
  return entraron;
}

/** Una espera más larga que la máxima es de un reloj que se corrigió. */
function toca({ abandonada, proximo }: Llegada): boolean {
  const falta = proximo - Date.now();
  return !abandonada && (falta <= 0 || falta > ESPERA_MAXIMA_MS);
}

async function recibir(cuenta: string | null, groupId: string, llegada: Llegada): Promise<boolean> {
  if (!useGroupKeyStore.getState().getKey(groupId)) {
    guardar(groupId, undefined);
    return false;
  }

  if (llegada.releer) {
    await marcarConTopic([groupId]);
    if (activeUserId() !== cuenta) return false;
    llegada = { ...llegada, releer: false };
    guardar(groupId, llegada);
  }

  // Hasta el final: un alta nueva puede estar en la página que no llegó (T-356).
  let leido = false;
  await drainNow(groupId, (ok, alFondo) => { leido = ok && alFondo === true; });
  if (activeUserId() !== cuenta) return false;

  // Mientras bajaba pudo cambiar: un respaldo restaurado la vuelve copia propia,
  // y otra lectura a la vez pudo haberla sacado (avisa sólo la que la saca).
  const vigente = leer()[groupId];
  if (!vigente) return false;
  llegada = vigente;

  const grupo = useGroupStore.getState().getById(groupId);
  if (grupo && !meFui(groupId)) {
    guardar(groupId, undefined);
    return !grupo.isDeleted;
  }
  if (!leido) return false;
  // Con el buzón leído entero, una baja nueva no tiene ningún alta que la siga.
  const expulsadoOtraVez = llegada.copia && llegada.baja !== undefined && bajaDe(groupId) > llegada.baja;
  if (llegada.porMiCuenta || expulsadoOtraVez) {
    guardar(groupId, undefined);
    return false;
  }
  if (!grupo || llegada.copia) {
    postergar(groupId, llegada);
    return false;
  }

  // T-360: era una clave reenviada después de salir o de que me sacaran. Una de
  // link no se toca: la pidió la persona.
  if (llegada.avisar) {
    // Se olvida el cursor para que un alta posterior se lea desde cero.
    await marcarConTopic([groupId]);
    if (activeUserId() !== cuenta || leer()[groupId]?.copia !== false) return false;
    // Sin congelar en Personal: lo mío ya se congeló al salir.
    borrarCopiaDeGrupo(groupId);
  }
  guardar(groupId, undefined);
  return false;
}

function postergar(groupId: string, llegada: Llegada): void {
  const ahora = Date.now();
  const paso = Math.max(ahora - (llegada.ultima ?? ahora), 0);
  const vacio = (llegada.vacio ?? 0) + Math.min(paso, PASO_MAXIMO_MS);
  if (vacio < PLAZO_MS) {
    const espera = Math.min(Math.max(llegada.espera * 2, ESPERA_INICIAL_MS), ESPERA_MAXIMA_MS);
    guardar(groupId, { ...llegada, vacio, ultima: ahora, espera, proximo: ahora + espera });
  } else if (llegada.copia) {
    guardar(groupId, undefined);
  } else if (llegada.avisar) {
    // Soltar la clave no pierde nada: un reenvío posterior la vuelve a traer.
    limpiarPendienteDeDrenaje(groupId);
    useGroupKeyStore.getState().forgetKey(groupId);
    olvidarOfertas(groupId);
    guardar(groupId, undefined);
  } else {
    // La de un link no vuelve a llegar sola: se conserva y no se pide más.
    guardar(groupId, { ...llegada, abandonada: true });
  }
}
