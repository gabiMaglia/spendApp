import { useGroupStore } from '@/src/store/groupStore';
import { esYo, miIdEnElGrupo } from '@/src/store/identityAlias';
import type { Payer } from '@/src/types/models';

/**
 * **La plata se escribe con los ids del roster** (T-337).
 *
 * Quien enlazó otra cuenta sigue en `memberIds` con el id viejo. Los stores
 * pasan por acá al CREAR o editar en este teléfono, así ninguna pantalla tiene
 * que acordarse. No corre en el merge: lo que llega por sync y lo ya guardado
 * no se reescribe. `createdById`/`authorId` no se tocan: la firma se verifica
 * contra las claves de la cuenta que los declara.
 */
type Parte = { userId: string; amount: number; isPaid?: boolean };

type ConPlata = {
  paidById?: string;
  payers?: Payer[];
  splits?: Parte[];
  fromUserId?: string;
  toUserId?: string;
};

export function conIdsDelGrupo<T extends ConPlata>(
  registro: T, groupId: string, { edicion = false } = {},
): T {
  const grupo = useGroupStore.getState().groups.find(g => g.id === groupId);
  const roster = grupo?.memberIds ?? [];
  const mio = miIdEnElGrupo(roster);
  // Al EDITAR, una identidad que fue miembro (aunque después haya salido) es la
  // que el registro ya tenía: cambiarla movería la deuda sin que nadie lo pida.
  // `miembros` conserva las bajas. Lo NUEVO se escribe siempre con la vigente.
  const ajeno = (id: string) => esYo(id) && !roster.includes(id) && !(edicion && grupo?.miembros?.[id]);
  const usados = [
    registro.paidById, registro.fromUserId, registro.toUserId,
    ...(registro.payers ?? []).map(p => p.userId),
    ...(registro.splits ?? []).map(s => s.userId),
  ];
  if (!roster.includes(mio) || !usados.some(id => id !== undefined && ajeno(id))) return registro;

  const traducir = (id: string) => (ajeno(id) ? mio : id);
  const out: ConPlata = { ...registro };
  if (out.paidById !== undefined) out.paidById = traducir(out.paidById);
  if (out.fromUserId !== undefined) out.fromUserId = traducir(out.fromUserId);
  if (out.toUserId !== undefined) out.toUserId = traducir(out.toUserId);
  if (out.payers) out.payers = juntar(out.payers, traducir);
  if (out.splits) out.splits = juntar(out.splits, traducir);
  return out as T;
}

/** Traduce y suma lo que quede a nombre de la misma persona. */
function juntar<P extends Parte>(partes: P[], traducir: (id: string) => string): P[] {
  const porId = new Map<string, P>();
  for (const parte of partes) {
    const userId = traducir(parte.userId);
    const previa = porId.get(userId);
    porId.set(userId, previa
      ? {
        ...previa, amount: previa.amount + parte.amount,
        ...(previa.isPaid === undefined ? {} : { isPaid: previa.isPaid || parte.isPaid }),
      }
      : { ...parte, userId });
  }
  return [...porId.values()];
}
