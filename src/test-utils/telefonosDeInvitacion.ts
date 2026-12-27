/** Dos teléfonos en un solo proceso de Jest: se alternan los stores y el storage. */
import { createInvite, type GroupInvite } from '@/src/sync/invitaciones/groupInvite';
import { ensureIdentity, saveInvite } from '@/src/store/identityStore';
import { useAuthStore } from '@/src/store/authStore';
import { useUserStore } from '@/src/store/userStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore, type GroupKeyRecord } from '@/src/store/groupKeyStore';
import { createSecureStorage } from '@/src/utils/secureStorage';
import type { Group, User } from '@/src/types/models';

export const ANA  = usuario('u-ana-1', 'Ana');
export const BETO = usuario('u-beto-2', 'Beto');

export function usuario(id: string, name: string): User {
  return {
    id, name, email: `${id}@test.com`, authProvider: 'google',
    createdAt: 0, updatedAt: 0, isDeleted: false,
  };
}

export function grupo(memberIds: string[]): Group {
  return {
    id: 'g1', name: 'Viaje', memberIds, currency: 'ARS',
    // T-182: `miembros` es la fuente de verdad de `memberIds` (derivado) —
    // sin esto, `conAlta` (que admit() usa para sumar al invitado) no ve a
    // los miembros ya existentes y los pierde del roster.
    miembros: Object.fromEntries(memberIds.map((uid, i) => [uid, { estado: 'in' as const, at: i }])),
    createdAt: 0, createdById: ANA.id,
    updatedAt: 1_000, isDeleted: false,
  } as Group;
}

// --- alternancia de dispositivos ---------------------------------------------

// T-098 scoped storage: invites/pending_joins are stored under scoped keys like invites_v1::u:u-ana
// while identity/wrapkeys/device_id are per-device (unscoped)
const CLAVES_APARATO = ['identity_v1', 'wrapkeys_v1', 'device_id', 'clock_offset_v1'];   // dispositivo, sin scope
const CLAVES_CUENTA   = ['invites_v1', 'pending_joins_v1', 'used_joins_v1', 'entregas_v1'];            // por cuenta, con scope (T-098 · SEC L-4)

type Estado = {
  storage: Record<string, string | undefined>;
  groups: Group[];
  users: User[];
  keys: GroupKeyRecord[];
  me: User;
};

const guardados = new Map<string, Estado>();
let actual: string | null = null;

function capturar(): Estado | null {
  if (!actual) return null;
  const storage = createSecureStorage('groupkeys');
  const uid = useAuthStore.getState().currentUser!.id;
  return {
    storage: Object.fromEntries([
      ...CLAVES_APARATO.map(k => [k, storage.getString(k)]),
      ...CLAVES_CUENTA.map(k => [k, storage.getString(`${k}::u:${uid}`)]),
    ]),
    groups: useGroupStore.getState().groups,
    users:  useUserStore.getState().users,
    keys:   useGroupKeyStore.getState().keys,
    me:     useAuthStore.getState().currentUser!,
  };
}

/** Cambia de dispositivo. El primero de cada id arranca en blanco. */
export function usar(id: string, me: User): void {
  const anterior = capturar();
  if (anterior && actual) guardados.set(actual, anterior);

  const storage = createSecureStorage('groupkeys');
  storage.clearAll();

  const estado = guardados.get(id);
  if (estado) {
    // Restore unscoped device keys
    for (const k of CLAVES_APARATO) {
      const v = estado.storage[k];
      if (v !== undefined) storage.set(k, v);
    }
    // Restore scoped account keys with the NEW user's ID (not the old one)
    for (const k of CLAVES_CUENTA) {
      const v = estado.storage[k];
      if (v !== undefined) storage.set(`${k}::u:${me.id}`, v);
    }
    useGroupStore.setState({ groups: estado.groups });
    useUserStore.setState({ users: estado.users });
    useGroupKeyStore.setState({ keys: estado.keys });
  } else {
    useGroupStore.setState({ groups: [] });
    useUserStore.setState({ users: [] });
    useGroupKeyStore.setState({ keys: [] });
  }

  useAuthStore.setState({ currentUser: me });
  actual = id;
}

/** Cada test arranca con los dos teléfonos en blanco. */
export function olvidarTelefonos(): void {
  guardados.clear();
  actual = null;
  for (const id of ['groups', 'users', 'groupkeys'] as const) createSecureStorage(id).clearAll();
}

/** Escenario base: Ana con el grupo y su clave, y una invitación emitida. */
export function anaInvita(): { invite: GroupInvite; clave: string; identidadDeAna: string } {
  usar('ana', ANA);
  useGroupStore.setState({ groups: [grupo([ANA.id])] });
  useUserStore.setState({ users: [ANA] });

  const record = useGroupKeyStore.getState().ensureKey('g1');
  const identidadDeAna = ensureIdentity().publicKey;
  const invite = createInvite('g1', 'Viaje', identidadDeAna);
  saveInvite(invite);

  return { invite, clave: record.key, identidadDeAna };
}
