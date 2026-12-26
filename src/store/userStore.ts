import { create } from 'zustand';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { readScoped, writeScopedLazy } from './userScope';
import { leerBlobArreglo } from './leerBlob';
import { mergeUsersPure } from './mergeUsersPure';
import i18n from '@/src/i18n';
import { preservarAvatar } from './userAvatar';
import { sinFotoInvalida } from '@/src/services/avatarSize';
import type { User } from '@/src/types/models';
import { syncedNow } from '@/src/utils/syncedClock';

const storage = createSecureStorage('users');
const KEY = 'data_v1';

interface UserStoreState {
  users: User[];
  getUserById: (id: string) => User | undefined;
  getUserName: (id: string) => string;
  addOrUpdateUser: (user: User) => void;
  removeUser: (id: string) => void;
  mergeUsers: (incoming: User[], now?: number) => void;
  hydrate: () => void;
}

function persist(users: User[]) {
  writeScopedLazy(storage, KEY, () => JSON.stringify(users));
}

export const useUserStore = create<UserStoreState>((set, get) => ({
  users: [],

  getUserById: (id) => get().users.find(u => u.id === id),

  /**
   * El nombre visible de alguien.
   *
   * **Una cuenta borrada se rotula en el idioma del que MIRA** (T-074 · T-091
   * §6.1). El `name` que llega dice «Cuenta borrada» en el idioma del que se
   * borró; `deletedAt` es lo que permite ignorarlo y escribir el propio. Un peer
   * viejo no manda `deletedAt` y cae al `name` literal, que es correcto.
   *
   * `i18n.t` y no `useTranslation` porque esto no es un componente. Hay
   * precedente en `src/constants/legal.ts` y en `src/components/CommentThread.tsx`.
   */
  getUserName: (id) => {
    const u = get().users.find(x => x.id === id);
    if (!u) return 'Usuario';
    return u.deletedAt ? i18n.t('account_delete.anon_name') : u.name;
  },

  removeUser: (id) => {
    const users = get().users.map(u =>
      u.id === id ? { ...u, isDeleted: true, updatedAt: syncedNow() } : u,
    );
    persist(users);
    set({ users });
  },

  addOrUpdateUser: (entrante) => {
    const user = sinFotoInvalida(entrante); // SEG-1
    const current = get().users;
    const idx = current.findIndex(u => u.id === user.id);
    const users = idx === -1
      ? [...current, user]
      : current.map(u => u.id === user.id ? preservarAvatar(u, { ...u, ...user }) : u);
    persist(users);
    set({ users });
  },

  /**
   * LWW merge para sync P2P — propaga perfiles de otros usuarios.
   *
   * ⚠️ **El perfil ajeno NO se verifica, y es una decisión escrita, no un
   * olvido** (T-091). `CORE_KINDS` no incluye `'user'`, así que estos registros
   * no pasan por ninguna firma: **cualquiera con la clave de un grupo puede
   * cambiarle el nombre y la foto visibles a cualquier miembro.** El riesgo se
   * acepta declarado — está acotado a miembros del grupo, es **reversible**
   * (el dueño reescribe su nombre y gana por LWW con `updatedAt` nuevo) y **no
   * mueve un centavo**: los importes viven en `Expense` y `Payment`, que sí
   * están firmados desde T-041. «Reversible» es la premisa que T-137 (ADR-012)
   * tuvo que restaurar: sin tope de reloj, un `updatedAt: 9e15` la volvía
   * falsa — el dueño no podía volver a ganar nunca. `mergeUsersLWW`
   * (`./mergeUsersLWW.ts`) descarta el desempate por fecha para cualquier
   * `updatedAt` a más de `TOLERANCIA_RELOJ_MS` de `now`, así que el riesgo
   * aceptado hoy es **suplantación visual reversible**, no permanente. Ver
   * ADR-012 opción 1 (`engram/02_architecture.md`).
   *
   * **Lo que sí conviene saber, y la auditoría lo agregó:** el dueño **no se
   * entera**. Su propio teléfono filtra su perfil del sobre entrante
   * (`applyDelta.ts`, T-048), así que él sigue viendo su nombre correcto y el
   * vandalizado lo ve el resto del grupo.
   *
   * Firmarlo se auditó y **se descartó**: `avatar` no puede entrar al núcleo
   * porque `preservarAvatar` reescribe el registro después de recibirlo, y seis
   * caminos de esta app crean `User` de terceros —dos de ellos para gente que
   * **no tiene la app y por lo tanto no tiene clave con qué firmar**—, así que
   * la marca sería ruido permanente sobre gente honesta. El costeo completo está
   * en `engram/plans/T-091.md`; el guard que impide reabrirlo por descuido, en
   * `src/sync/__tests__/usersNoEstaFirmado.test.ts`.
   *
   * `now` se inyecta con default `syncedNow()` ACÁ, no dentro de
   * `mergeUsersLWW`: esa función es pura y no puede importar `syncedClock`
   * (abre almacenamiento nativo). Los tres caminos que sincronizan perfiles
   * —relay y QR (comparten `applyDelta`, `applyDelta.ts`) y backup
   * (`src/services/backup.ts:119`)— no pasan `now`, así que los tres heredan
   * este default.
   */
  mergeUsers: (incoming, now = syncedNow()) => {
    const merged = mergeUsersPure(get().users, incoming.map(sinFotoInvalida), now);
    persist(merged);
    set({ users: merged });
  },

  hydrate: () => {
    const raw = readScoped(storage, KEY);
    // Un dato corrupto NO puede tirar acá: hydrate corre en el arranque de la app
    // (app/_layout.tsx) y una excepción deja isLoading en true para siempre,
    // trabando la pantalla de carga sin salida. Ya pasó con la sesión (T-020);
    // estos stores habían quedado sin la misma protección.
    let users: User[] = leerBlobArreglo<User>(storage, KEY, raw);
    set({ users });
  },
}));
