/**
 * Grupos cuya clave ya está y todavía no se ven (T-360): la primera bajada
 * puede fallar o no traer nada. Se anotan acá y se reintentan en cada lectura
 * de contactos (arranque, reconexión, poll).
 */
import { createSecureStorage } from '@/src/utils/secureStorage';
import { readScoped, writeScoped, activeUserId } from '@/src/store/userScope';
import { esYo } from '@/src/store/identityAlias';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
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

type Llegada = {
  /** El grupo ya estaba en el teléfono: no se borra pase lo que pase. */
  copia: boolean;
  /** Vino por contacto: se avisa al llegar y se puede deshacer. */
  avisar: boolean;
  proximo: number;
  espera: number;
  /** Primera lectura que no lo trajo. */
  desde?: number;
  /** Reingreso: releer el buzón desde cero antes de publicar nada. */
  releer?: boolean;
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

const nueva = (copia: boolean, avisar: boolean): Llegada => ({ copia, avisar, proximo: 0, espera: 0 });

/** Claves recién adoptadas. Se anotan antes de bajar, por si la app se cierra. */
export function anotarLlegadas(groupIds: string[]): void {
  for (const id of groupIds) guardar(id, nueva(Boolean(useGroupStore.getState().getById(id)), true));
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
      guardar(id, { ...previa, proximo: 0, espera: 0, desde: undefined });
    } else if (meFui(id) && !saliendo.includes(id)) {
      guardar(id, { ...nueva(true, true), releer: true });
    }
  }
}

/** Claves sin grupo: lo que quedó así antes de que esto se anotara. */
function anotarSueltas(): void {
  const lista = leer();
  for (const { groupId } of useGroupKeyStore.getState().keys) {
    if (lista[groupId] || useGroupStore.getState().getById(groupId)) continue;
    guardar(groupId, nueva(false, claveLocalVinoDeContacto(groupId)));
  }
}

/**
 * ¿El grupo me da por fuera? La fecha del alta y de la baja ya las resolvió el
 * merge del roster: una clave reenviada no lo cambia, un alta nueva sí.
 */
function meFui(groupId: string): boolean {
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
    if (llegada.proximo > Date.now()) continue;
    if (await recibir(cuenta, groupId, llegada)) entraron.push({ groupId, avisar: llegada.avisar });
  }
  return entraron;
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

  let leido = false;
  await drainNow(groupId, ok => { leido = ok; });
  if (activeUserId() !== cuenta) return false;

  const grupo = useGroupStore.getState().getById(groupId);
  if (grupo && !meFui(groupId)) {
    // Dos lecturas a la vez: avisa sólo la que saca la anotación.
    if (!leer()[groupId]) return false;
    guardar(groupId, undefined);
    return !grupo.isDeleted;
  }
  if (!leido) return false;
  if (!grupo || llegada.copia) {
    postergar(groupId, llegada);
    return false;
  }

  // T-360: era una clave reenviada después de salir o de que me sacaran. Una de
  // link no se toca: la pidió la persona.
  if (llegada.avisar) {
    // Se olvida el cursor para que un alta posterior se lea desde cero.
    await marcarConTopic([groupId]);
    if (activeUserId() !== cuenta) return false;
    // Sin congelar en Personal: lo mío ya se congeló al salir.
    borrarCopiaDeGrupo(groupId);
  }
  guardar(groupId, undefined);
  return false;
}

function postergar(groupId: string, llegada: Llegada): void {
  const ahora = Date.now();
  const desde = llegada.desde ?? ahora;
  if (ahora - desde < PLAZO_MS) {
    const espera = Math.min(Math.max(llegada.espera * 2, ESPERA_INICIAL_MS), ESPERA_MAXIMA_MS);
    guardar(groupId, { ...llegada, desde, espera, proximo: ahora + espera });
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
    guardar(groupId, { ...llegada, proximo: Number.MAX_SAFE_INTEGER });
  }
}
