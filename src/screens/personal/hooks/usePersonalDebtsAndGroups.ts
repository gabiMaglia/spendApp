import { useMemo } from 'react';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { esYo } from '@/src/store/identityAlias';
import { useDirectedDebts } from '@/src/store/selectors';
import { useFx } from '@/src/store/useFx';
import { sumarDeudas } from '@/src/services/fxTotals';

/** "Te deben"/"Debés" (ADR-006) en la moneda de pantalla, y mis grupos activos. */
export function usePersonalDebtsAndGroups() {
  const { currentUser } = useAuthStore();
  const deudas = useDirectedDebts(currentUser?.id ?? '');
  const { fx, display, loading } = useFx();
  const { deben, debo } = useMemo(() => sumarDeudas(deudas, display, fx), [deudas, display, fx]);

  const groups = useGroupStore(st => st.groups);
  const misGrupos = useMemo(
    () => groups.filter(g => !g.isDeleted && !!currentUser && g.memberIds.some(esYo)),
    [groups, currentUser],
  );

  return {
    currentUser, misGrupos,
    owedToMe: deben.totalMinor,
    youOwe: debo.totalMinor,
    sinConvertirAFavor: deben.unconverted,
    sinConvertirEnContra: debo.unconverted,
    deudasPendientes: loading && (deben.pending || debo.pending),
    meDebenPendiente: loading && deben.pending,
  };
}
