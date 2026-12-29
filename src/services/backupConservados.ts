/**
 * T-346: con un respaldo propio, lo que está en el archivo queda como en él y se
 * conserva lo que no se mete en eso; uno ajeno sólo agrega grupos. Acá se
 * decide qué del teléfono se queda y qué entra del archivo.
 */
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useUserStore } from '@/src/store/userStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { useCommentStore } from '@/src/store/commentStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { esYo } from '@/src/store/identityAlias';
import { expensePayers } from '@/src/algorithms/payers';
import type { Group } from '@/src/types/models';
import type { BackupFile } from './backupFormato';

/**
 * De otra cuenta, o que no dice de quién es: ninguna versión publicada exportó
 * sin `ownerId`, así que uno sin él no puede reemplazar lo mío (T-415).
 */
export function esRespaldoAjeno(backup: BackupFile): boolean {
  return !esYo(backup.ownerId);
}

/**
 * Qué cuentas pasarían a ser mías con un respaldo que entra como propio (T-415):
 * no va firmado, así que se pregunta antes. Con el nombre que ya tienen acá.
 */
export function identidadesQueSuma(backup: BackupFile): string[] {
  const nombre = (id: string) =>
    [...useUserStore.getState().users, ...backup.users].find(u => u.id === id && u.name)?.name ?? id;
  return [...new Set(backup.aliases ?? [])].filter(id => !esYo(id) && id !== backup.ownerId).map(nombre);
}

/**
 * Con un ajeno, todos los míos. Si no, los que no están en el archivo y tienen
 * clave: crear un grupo, traspasarlo o entrar la deja siempre, y un respaldo
 * ajeno, nunca; sin ella el grupo lo puso otro archivo y no se queda.
 * Tampoco los que cuelgan (por la marca, directo o en cadena) de uno que sí
 * está: un anterior existe antes que su sucesor, así que un respaldo real con el
 * sucesor lo trae. A los que quedan se suman sus anteriores: su saldo es parte
 * del de ellos.
 */
function gruposConservados(backup: BackupFile, locales: readonly Group[]): Group[] {
  if (esRespaldoAjeno(backup)) return [...locales];
  const enArchivo = new Set(backup.groups.map(g => g.id));
  const marcas = new Map(locales.map(g => [g.id, g.supersededByGroupId]));
  const cuelgaDelArchivo = (id: string) => {
    const vistos = new Set([id]);
    for (let m = marcas.get(id); m && !vistos.has(m); m = marcas.get(m)) {
      if (enArchivo.has(m)) return true;
      vistos.add(m);
    }
    return false;
  };

  const { getKey } = useGroupKeyStore.getState();
  const ids = new Set(
    locales.filter(g => !enArchivo.has(g.id) && getKey(g.id) && !cuelgaDelArchivo(g.id)).map(g => g.id));
  const anterior = (g: Group) =>
    enArchivo.has(g.id) && !ids.has(g.id) && ids.has(g.supersededByGroupId ?? '');
  for (let nuevos = locales.filter(anterior); nuevos.length > 0; nuevos = locales.filter(anterior)) {
    for (const g of nuevos) ids.add(g.id);
  }
  return locales.filter(g => ids.has(g.id));
}

/**
 * Los grupos del archivo que entran, y los ids donde no entra nada suyo. El
 * respaldo no va firmado, así que una marca suya nunca apunta a un grupo que ya
 * se queda: le sumaría su deuda.
 */
function delRespaldo(backup: BackupFile, locales: readonly Group[], ids: ReadonlySet<string>) {
  const ajeno = esRespaldoAjeno(backup);
  const sucesores = locales.flatMap(g => g.supersededByGroupId ?? []);
  // Un ajeno tampoco trae el sucesor de un grupo mío: vaciaría el mío.
  // Ni un grupo sin id: por ahí entrarían registros personales.
  const cerrados = new Set([...ids, ...(ajeno ? [...sucesores, ''] : [])]);
  const entran = backup.groups.filter(g => !cerrados.has(g.id));
  const nuevos = new Set(entran.map(g => g.id));
  const vale = (sucesor = '') => (ajeno ? nuevos.has(sucesor) : !ids.has(sucesor));
  return {
    cerrados,
    grupos: entran.map(g => (vale(g.supersededByGroupId) ? g : { ...g, supersededByGroupId: undefined })),
  };
}

export function separarLoConservado(backup: BackupFile) {
  const locales = useGroupStore.getState().groups;
  const groups = gruposConservados(backup, locales);
  const ids = new Set(groups.map(g => g.id));
  const { cerrados, grupos } = delRespaldo(backup, locales, ids);

  // Un ajeno sólo agrega: se queda todo lo mío, también lo personal, que no tiene
  // grupo (T-427), y del archivo entra sólo lo que es de un grupo que entra.
  const ajeno = esRespaldoAjeno(backup);
  const entrantes = new Set(grupos.map(g => g.id));
  const seQueda = (r: { groupId: string }) => ajeno || ids.has(r.groupId);

  const expenses = useExpenseStore.getState().expenses.filter(seQueda);
  const gastos = new Set(expenses.map(e => e.id));
  const payments = usePaymentStore.getState().payments.filter(seQueda);
  const recurring = useRecurringStore.getState().recurring.filter(seQueda);
  const comments = useCommentStore.getState().comments.filter(c => ajeno || gastos.has(c.expenseId));

  const personas = new Set([
    ...groups.flatMap(g => [...Object.keys(g.miembros ?? {}), ...g.memberIds, g.createdById]),
    ...expenses.flatMap(e => [e.createdById, ...expensePayers(e).map(p => p.userId), ...e.splits.map(s => s.userId)]),
    ...payments.flatMap(p => [p.fromUserId, p.toUserId]),
    ...comments.map(c => c.authorId),
  ]);
  // Mi perfil vuelve al del archivo, como el resto de lo mío; si es ajeno, no.
  const yo = useAuthStore.getState().currentUser?.id;
  if (yo && ajeno) personas.add(yo);
  else if (backup.users.some(u => u.id === yo)) personas.delete(yo!);
  // Con un ajeno se quedan todos mis perfiles, también los de fuera de un grupo.
  const users = useUserStore.getState().users.filter(u => ajeno || personas.has(u.id));
  const mios = new Set(users.map(u => u.id));

  // Nada del archivo entra en un grupo cerrado ni pisa un registro de los míos.
  const propios = new Set([...expenses, ...payments, ...recurring, ...comments].map(r => r.id));
  const entra = (r: { id: string; groupId: string }) =>
    !propios.has(r.id) && (ajeno ? entrantes.has(r.groupId) : !cerrados.has(r.groupId));
  const fuera = new Set([...gastos, ...backup.expenses.filter(e => !entra(e)).map(e => e.id)]);

  return {
    ids,
    personas,
    conservado: { groups, expenses, payments, recurring, comments, users },
    archivo: {
      groups: grupos,
      expenses: backup.expenses.filter(entra),
      payments: backup.payments.filter(entra),
      recurring: (backup.recurring ?? []).filter(entra),
      comments: (backup.comments ?? []).filter(c => !fuera.has(c.expenseId) && !propios.has(c.id)),
      users: backup.users.filter(u => !personas.has(u.id) && !mios.has(u.id)),
    },
  };
}

/** El archivado del respaldo, más el de los grupos conservados. */
export function archivadoCon(
  ids: ReadonlySet<string>, archivo: NonNullable<BackupFile['archived']>,
): NonNullable<BackupFile['archived']> {
  const { archivedIds, reasons } = useArchiveStore.getState();
  const mios = archivedIds.filter(id => ids.has(id));
  return {
    ids: [...new Set([...archivo.ids.filter(id => !ids.has(id)), ...mios])],
    reasons: { ...archivo.reasons, ...Object.fromEntries(mios.map(id => [id, reasons[id]!])) },
  };
}
