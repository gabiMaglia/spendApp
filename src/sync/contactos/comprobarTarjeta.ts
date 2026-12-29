import { useUserStore } from '@/src/store/userStore';
import { activeUserId } from '@/src/store/userScope';
import { syncedNow } from '@/src/utils/syncedClock';
import { withTimeout } from '@/src/utils/withTimeout';
import type { ContactCard } from './contactChannel';
import { candidatas, motivoDe, type Motivo } from './candidatas';
import {
  anotarComprobacion, contactosPorComprobar, getPeer, type PorComprobar,
} from './contactPeers';
import { esTarjetaBienFormada, estadoDeFirma } from './tarjetaFirmada';

/**
 * ¿Es quien dice ser? (T-207 · ADR-019). El registro de Supabase guarda qué
 * teléfonos tiene cada cuenta, y sólo su dueño puede anotarse.
 */
const CONSULTA_TIMEOUT_MS = 4_000;
/** Cualquiera con mi código puede llenarme el buzón de tarjetas. */
const MAX_CONSULTAS = 20;

/** Carga perezosa: `deviceKeys` → `authStore` termina importando este canal. */
async function preguntar(cuenta: string): Promise<{ ok: boolean; keys: string[] }> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const m = require('@/src/sync/confianza/deviceKeys') as typeof import('@/src/sync/confianza/deviceKeys');
    return await m.queryAccountKeys(cuenta);
  } catch {
    return { ok: false, keys: [] };
  }
}

type Respuesta = 'si' | PorComprobar;
export type Consulta = (cuenta: string, identidad: string) => Promise<Respuesta>;

/** Una por lote: no repite cuentas, y si el servidor no contesta no insiste. */
export function crearConsulta(): Consulta {
  const vistas = new Map<string, string[]>();
  let sinServidor = false;

  return async (cuenta, identidad) => {
    let claves = vistas.get(cuenta);
    if (!claves) {
      if (sinServidor || vistas.size >= MAX_CONSULTAS) return 'sin_respuesta';
      const r = await withTimeout(preguntar(cuenta), CONSULTA_TIMEOUT_MS, { ok: false, keys: [] });
      if (!r.ok) { sinServidor = true; return 'sin_respuesta'; }
      claves = r.keys.map(k => k.toLowerCase());
      vistas.set(cuenta, claves);
    }
    if (claves.includes(identidad.toLowerCase())) return 'si';
    // Sin ninguna clave: un invitado, o una cuenta que nunca llegó a anotarse.
    return claves.length === 0 ? 'sin_prueba' : 'no_coincide';
  };
}

/** `null`: está dañada o la firma no cierra. Sin `porComprobar`: comprobada. */
export async function juzgarTarjeta(
  card: ContactCard, consultar: Consulta,
): Promise<{ firmada: boolean; porComprobar?: PorComprobar } | null> {
  if (!esTarjetaBienFormada(card)) return null;
  const firma = estadoDeFirma(card);
  if (firma === 'invalida') return null;
  if (firma === 'ausente') return { firmada: false, porComprobar: 'sin_prueba' };

  const previo = getPeer(card.userId);
  if (previo && !previo.porComprobar && previo.identityPublicKey === card.identityPublicKey) return { firmada: true };

  const r = await consultar(card.userId, card.identityPublicKey);
  return r === 'si' ? { firmada: true } : { firmada: true, porComprobar: r };
}

/**
 * Vuelve a preguntar por un contacto sin comprobar. Sirve al que se agregó sin
 * red y al que se anotó después. Sin firma no hay nada que preguntar: la
 * identidad de una tarjeta vieja la pudo copiar cualquiera.
 */
export async function volverAComprobar(userId: string): Promise<'si' | Motivo> {
  const peer = contactosPorComprobar()[userId];
  if (!peer) return 'si';

  const cuenta = activeUserId();
  const consultar = crearConsulta();
  const respuestas: Record<string, Respuesta> = {};
  for (const c of candidatas(peer)) {
    if (c.firmada && c.identityPublicKey) respuestas[c.identityPublicKey] = await consultar(userId, c.identityPublicKey);
  }
  if (activeUserId() !== cuenta) return 'sin_respuesta';

  const suya = anotarComprobacion(userId, respuestas);
  const guardado = useUserStore.getState().getUserById(userId);
  // El contacto se veía con el nombre del que llegó primero.
  if (suya?.perfil && guardado) {
    useUserStore.getState().addOrUpdateUser({ ...guardado, ...suya.perfil, updatedAt: syncedNow() });
  }
  return motivoDe(getPeer(userId));
}
