import { useState } from 'react';

import { marcarRezagadosVistos, rezagadosDe, rezagadosVistos } from '@/src/services/recurrentesDelTraspaso';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import type { Group } from '@/src/types/models';

/** `cantidad` es 0 si no hay rezagados o ya se vieron todos. */
export function useRecurrentesRezagados(group: Group): { cantidad: number; descartar: () => void } {
  const groups = useGroupStore(s => s.groups);
  const recurring = useRecurringStore(s => s.recurring);
  const yo = useAuthStore(s => s.currentUser?.id);
  // En estado y no leído al pintar: el compilador no vería cambiar el disco.
  const [vistos, setVistos] = useState(() => rezagadosVistos(group.id));
  const ids = rezagadosDe(group, groups, recurring, yo);

  function descartar() {
    marcarRezagadosVistos(group.id, ids);
    setVistos(rezagadosVistos(group.id));
  }

  return { cantidad: ids.some(id => !vistos.includes(id)) ? ids.length : 0, descartar };
}
