import { create } from 'zustand';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { readScoped, writeScopedLazy } from './userScope';
import { leerBlobArreglo } from './leerBlob';
import { mergeByIdLevels } from './mergeLevels';
import { siguienteUpdatedAt } from './relojDelMerge';
import { signOnCreate } from '@/src/sync/confianza/signOnWrite';
import { schedulePublish } from '@/src/store/publicarGrupo';
import { useExpenseStore } from './expenseStore';

/**
 * Un comentario no sabe a qué grupo pertenece: cuelga del gasto. Se resuelve
 * acá para poder publicarlo, y los de movimientos personales (sin grupo) no
 * viajan a ningún lado.
 */
function publicarDelGasto(expenseId: string): void {
  const groupId = useExpenseStore.getState().expenses.find(e => e.id === expenseId)?.groupId;
  if (groupId) schedulePublish(groupId);
}
import type { ExpenseComment } from '@/src/types/models';
import { syncedNow } from '@/src/utils/syncedClock';

/**
 * Cuánto pueden separarse el sello del gasto borrado y el de un comentario que
 * cayó con él (el mismo gesto, milisegundos). Un borrado a propósito exige otro
 * toque y una confirmación: queda afuera.
 */
const MISMO_BORRADO_MS = 1_000;

const storage = createSecureStorage('comments');
const KEY = 'data_v1';

interface CommentStoreState {
  comments: ExpenseComment[];
  isLoading: boolean;
  /** Comentarios vivos de un gasto, del más viejo al más nuevo. */
  forExpense: (expenseId: string) => ExpenseComment[];
  addComment: (comment: ExpenseComment) => void;
  /** Tombstonea todos los comentarios de un gasto (cascada al borrarlo). */
  removeForExpense: (expenseId: string) => void;
  /** Revive los comentarios que se borraron junto con el gasto (`borradoEn` = su `updatedAt`). */
  restoreForExpense: (expenseId: string, borradoEn: number) => void;
  removeComment: (id: string) => void;
  mergeComments: (incoming: ExpenseComment[], now?: number) => void;
  hydrate: () => void;
}

function persist(comments: ExpenseComment[]) {
  writeScopedLazy(storage, KEY, () => JSON.stringify(comments));
}

export const useCommentStore = create<CommentStoreState>((set, get) => ({
  comments: [],
  isLoading: true,

  // Orden cronológico: una conversación se lee de arriba hacia abajo.
  forExpense: (expenseId) =>
    get().comments
      .filter(c => c.expenseId === expenseId && !c.isDeleted)
      .sort((a, b) => a.createdAt - b.createdAt),

  addComment: (comment) => {
    const comments = [...get().comments, signOnCreate('comment', comment)];
    persist(comments);
    set({ comments });

    publicarDelGasto(comment.expenseId);
  },

  // Tombstone, nunca DELETE físico (regla de negocio #1).
  // Cascada: al borrar un gasto sus comentarios se tombstonean también. Sin
  // esto quedaban huérfanos para siempre, apuntando a un gasto que ya no existe,
  // y viajando en cada delta de sync. Se tombstonea (no se borra físico) para
  // que el borrado se propague a los otros devices, igual que el del gasto.
  removeForExpense: (expenseId) => {
    const ahora = syncedNow();
    const comments = get().comments.map(c =>
      c.expenseId === expenseId && !c.isDeleted
        ? { ...c, isDeleted: true, updatedAt: siguienteUpdatedAt(c.updatedAt, ahora) }
        : c,
    );
    persist(comments);
    set({ comments });

    publicarDelGasto(expenseId);
  },

  // El modelo no guarda por qué se borró un comentario: se deduce del sello,
  // así también vale para lo que borró un teléfono con una versión anterior.
  restoreForExpense: (expenseId, borradoEn) => {
    const cayoConElGasto = (c: ExpenseComment) => c.expenseId === expenseId && c.isDeleted
      && Math.abs(c.updatedAt - borradoEn) <= MISMO_BORRADO_MS;
    if (!get().comments.some(cayoConElGasto)) return;

    const ahora = syncedNow();
    const comments = get().comments.map(c =>
      cayoConElGasto(c)
        ? { ...c, isDeleted: false, updatedAt: siguienteUpdatedAt(c.updatedAt, ahora) }
        : c,
    );
    persist(comments);
    set({ comments });

    publicarDelGasto(expenseId);
  },

  removeComment: (id) => {
    const ahora = syncedNow();
    const comments = get().comments.map(c =>
      c.id === id ? { ...c, isDeleted: true, updatedAt: siguienteUpdatedAt(c.updatedAt, ahora) } : c,
    );
    persist(comments);
    set({ comments });

    const expenseId = comments.find(c => c.id === id)?.expenseId;
    if (expenseId) publicarDelGasto(expenseId);
  },

  // LWW por updatedAt. Como cada comentario es un registro con id propio, dos
  // personas comentando el mismo gasto sin haber sincronizado NO se pisan.
  mergeComments: (incoming, now = syncedNow()) => {
    const merged = mergeByIdLevels('comment', get().comments, incoming, now);
    persist(merged);
    set({ comments: merged });
  },

  hydrate: () => {
    const raw = readScoped(storage, KEY);
    let comments: ExpenseComment[] = leerBlobArreglo<ExpenseComment>(storage, KEY, raw);
    set({ comments, isLoading: false });
  },
}));
