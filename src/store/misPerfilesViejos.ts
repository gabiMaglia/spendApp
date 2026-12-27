/**
 * Los grupos me siguen nombrando por el id con el que entré (T-337), así que
 * los demás leen ese perfil, no el de mi cuenta. Ellos no saben que somos la
 * misma persona; este teléfono sí, y le pone mi nombre (T-338).
 *
 * Se reescribe sólo en tres momentos: al enlazar, al cambiarme el nombre, y
 * una vez por grupo tras leer su buzón entero (quien ya venía enlazado).
 * Nunca al abrir: un aparato atrasado desharía una baja hecha en otro.
 *
 * Sólo el nombre: de un perfil que no es el activo la foto no viaja.
 */
import { useAuthStore } from './authStore';
import { useUserStore } from './userStore';
import { useGroupStore } from './groupStore';
import { esYo, misIdentidades } from './identityAlias';
import { readScoped, writeScoped } from './userScope';
import { schedulePublish } from './publicarGrupo';
import { TOLERANCIA_RELOJ_MS } from './relojDelMerge';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { FALLBACK_USER_NAME } from '@/src/utils/mergeProviderUser';
import { syncedNow } from '@/src/utils/syncedClock';
import es from '@/src/i18n/locales/es.json';
import en from '@/src/i18n/locales/en.json';
import pt from '@/src/i18n/locales/pt.json';
import type { User } from '@/src/types/models';

/** En los tres idiomas: el perfil viejo lo pudo haber creado otro teléfono. */
const DE_RELLENO: readonly string[] = [
  FALLBACK_USER_NAME, es.auth.guest_name, en.auth.guest_name, pt.auth.guest_name,
];

const storage = createSecureStorage('auth');
const KEY = 'perfiles_viejos_v1';

type Estado = {
  /** Vi la baja de una identidad mía: no se reescribe nunca más. */
  baja?: boolean;
  /** Por identidad, el `updatedAt` del relleno más nuevo que llegó del buzón. */
  relleno: Record<string, number>;
  /** Ídem del nombre elegido más nuevo: otro aparato mío ya lo puso. */
  elegido: Record<string, number>;
  /** Grupos cuyo buzón ya se leyó entero y se revisó. */
  revisados: string[];
};

function leer(): Estado {
  try {
    const v = JSON.parse(readScoped(storage, KEY) ?? '{}') as Partial<Estado>;
    return { baja: v.baja, relleno: v.relleno ?? {}, elegido: v.elegido ?? {}, revisados: v.revisados ?? [] };
  } catch {
    return { relleno: {}, elegido: {}, revisados: [] };
  }
}
const anotar = (e: Estado) => writeScoped(storage, KEY, JSON.stringify(e));

/**
 * Anota lo que llega del buzón sobre mis identidades, sin reescribir nada. La
 * baja no se adopta (los perfiles van sin firma), pero frena para siempre.
 */
export function anotarLoQueLlegaDeMisPerfiles(llegados: readonly User[]): void {
  const mios = llegados.filter(u => esYo(u.id));
  if (mios.length === 0) return;
  const e = leer();
  for (const u of mios) {
    if (u.deletedAt) e.baja = true;
    // Un `updatedAt` imposible ya lo descarta el merge de los demás (T-137).
    else if (u.updatedAt <= syncedNow() + TOLERANCIA_RELOJ_MS) {
      const vistos = DE_RELLENO.includes(u.name) ? e.relleno : e.elegido;
      vistos[u.id] = Math.max(vistos[u.id] ?? 0, u.updatedAt);
    }
  }
  anotar(e);
}

/** Al enlazar sólo se tapa un relleno; un cambio de nombre pisa cualquiera. */
export function ponerNombreAMisPerfilesViejos({ renombre = false }: { renombre?: boolean } = {}): void {
  reescribir(renombre ? () => true : perfil => DE_RELLENO.includes(perfil.name));
}

/**
 * Se llama con el buzón de `groupId` recién leído entero. Quien me admitió pudo
 * crear mi perfil como invitado, más nuevo que el nombre que ya puse.
 */
export function revisarMisPerfilesViejos(groupId: string): void {
  if (misIdentidades().length < 2) return;   // sin enlazar no hay qué revisar
  const e = leer();
  const grupo = useGroupStore.getState().getById(groupId);
  if (!grupo || e.revisados.includes(groupId)) return;
  anotar({ ...e, revisados: [...e.revisados, groupId] });
  reescribir(perfil => {
    // Sólo los de ESTE grupo: la baja de otro puede estar en un buzón sin leer.
    if (!grupo.memberIds.includes(perfil.id)) return false;
    const llegado = e.relleno[perfil.id] ?? 0;
    const relleno = DE_RELLENO.includes(perfil.name) ? Math.max(llegado, perfil.updatedAt) : llegado;
    // Lo último es un nombre que elegí en otro aparato: el mío puede ser el viejo.
    if ((e.elegido[perfil.id] ?? 0) > relleno) return false;
    return relleno >= perfil.updatedAt;
  });
}

function reescribir(hayQuePisar: (perfil: User) => boolean): void {
  const yo = useAuthStore.getState().currentUser;
  const e = leer();
  if (!yo || yo.deletedAt || e.baja) return;

  for (const perfil of useUserStore.getState().users) {
    if (perfil.id === yo.id || !esYo(perfil.id) || perfil.deletedAt || !hayQuePisar(perfil)) continue;
    const relleno = e.relleno[perfil.id] ?? 0;
    if (perfil.name === yo.name && relleno < perfil.updatedAt) continue;

    // Por encima del sello anterior y del relleno: si no, no gana en los demás.
    const updatedAt = Math.max(syncedNow(), perfil.updatedAt + 1, relleno + 1);
    useUserStore.getState().addOrUpdateUser({ ...perfil, name: yo.name, updatedAt });
    for (const g of useGroupStore.getState().groups) {
      if (g.memberIds.includes(perfil.id)) schedulePublish(g.id);
    }
  }
}
