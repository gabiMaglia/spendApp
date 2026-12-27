import { Alert } from 'react-native';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useGroupStore } from '@/src/store/groupStore';
import { mismaPersona } from '@/src/store/identityAlias';

/**
 * La regla de «este grupo no acepta cambios» (T-362). La consultan las
 * ACCIONES del usuario en el momento de escribir; las pantallas, sólo para
 * mostrarlo. No va en los stores: lo que llega del buzón, las cuotas, la salida
 * del grupo y el traspaso por dentro tienen que poder escribir igual.
 */
export type Cierre = 'archivado' | 'no_disponible';
type Traducir = (clave: string) => string;

const AVISOS: Record<Cierre, [string, string]> = {
  archivado:     ['groups.archived_readonly_title', 'groups.archived_readonly_hint'],
  no_disponible: ['expense.group_unavailable_title', 'expense.group_unavailable_body'],
};

/** `null` = acepta cambios. Sin `groupId` es un registro personal. */
export function cierreDeGrupo(groupId: string | undefined, yo: string | undefined): Cierre | null {
  if (!groupId) return null;
  const grupo = useGroupStore.getState().groups.find(g => g.id === groupId);
  if (!grupo || grupo.isDeleted || !yo || !grupo.memberIds.some(m => mismaPersona(m, yo))) return 'no_disponible';
  return useArchiveStore.getState().isArchived(groupId) ? 'archivado' : null;
}

/**
 * Además, uno ya traspasado no se traspasa de nuevo (duplicaría la deuda) ni
 * admite gente (T-371), aunque su sucesor todavía no haya llegado.
 */
export function cierreParaTraspaso(groupId: string, yo: string | undefined): Cierre | null {
  const superado = useGroupStore.getState().groups.some(g => g.id === groupId && g.supersededByGroupId);
  return cierreDeGrupo(groupId, yo) ?? (superado ? 'archivado' : null);
}

/** `true` = no tocar los miembros ni invitar; ya se le dijo al usuario por qué. */
export function rechazaAltas(groupId: string, yo: string | undefined, t: Traducir): boolean {
  const cierre = cierreParaTraspaso(groupId, yo);
  if (cierre) avisarCierre(cierre, t);
  return cierre !== null;
}

export function avisarCierre(cierre: Cierre, t: Traducir): void {
  const [titulo, cuerpo] = AVISOS[cierre];
  Alert.alert(t(titulo), t(cuerpo));
}

/** `true` = no escribir; ya se le dijo al usuario por qué. */
export function rechazaCambios(groupId: string | undefined, yo: string | undefined, t: Traducir): boolean {
  const cierre = cierreDeGrupo(groupId, yo);
  if (cierre) avisarCierre(cierre, t);
  return cierre !== null;
}
