import { useMemo } from 'react';

import { mismaPersona } from '@/src/store/identityAlias';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import type { Group, RecurringExpense } from '@/src/types/models';

export type Recurrente = { plantilla: RecurringExpense; grupo?: Group; archivado: boolean };

/** Plantillas vivas: las personales y las de grupos vivos donde estoy. */
export function useRecurrentes(): Recurrente[] {
  const recurring = useRecurringStore(s => s.recurring);
  const groups = useGroupStore(s => s.groups);
  const archivedIds = useArchiveStore(s => s.archivedIds);
  const yo = useAuthStore(s => s.currentUser?.id) ?? '';

  return useMemo(() => recurring.flatMap((plantilla): Recurrente[] => {
    // Un dato roto recibido no puede tumbar la pantalla.
    if (plantilla.isDeleted || typeof plantilla.rule?.startDate !== 'number') return [];
    if (plantilla.groupId === '') return [{ plantilla, archivado: false }];
    const grupo = groups.find(g => g.id === plantilla.groupId);
    if (!grupo || grupo.isDeleted || !grupo.memberIds.some(m => mismaPersona(m, yo))) return [];
    return [{ plantilla, grupo, archivado: archivedIds.includes(grupo.id) }];
  }), [recurring, groups, archivedIds, yo]);
}
