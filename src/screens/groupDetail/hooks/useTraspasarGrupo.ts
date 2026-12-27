import { useEffect, useRef, useState } from 'react';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { useUnaSolaVez } from '@/src/hooks/useUnaSolaVez';
import { avisarCierre, cierreParaTraspaso } from '@/src/services/grupoCerrado';
import { traspasarGrupo } from '@/src/services/groupTraspaso';
import { leerAntesDeTraspasar } from '@/src/services/leerAntesDeTraspasar';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import type { Group, User } from '@/src/types/models';

/** Confirmar el traspaso: primero se lee el grupo, después se traspasa. */
export function useTraspasarGrupo({ visible, onClose, group, currentUser }: {
  visible: boolean;
  onClose: () => void;
  group: Group;
  currentUser: User | null;
}): { confirmar: () => void; leyendo: boolean } {
  const { t } = useTranslation();
  const [leyendo, setLeyendo] = useState(false);
  // Cada apertura es un turno: cerrar (o desmontar) es arrepentirse del pedido.
  const turno = useRef(0);
  useEffect(() => () => { turno.current += 1; setLeyendo(false); }, [visible]);

  function traspasar(yo: string): boolean {
    // El traspaso de otro puede llegar con la hoja abierta o en esa lectura.
    const cierre = cierreParaTraspaso(group.id, yo);
    if (cierre) { onClose(); avisarCierre(cierre, t); return false; }
    const nuevo = traspasarGrupo(
      useGroupStore.getState().getById(group.id) ?? group,
      t('groups.carryover_description', { name: group.name }),
      yo,
    );
    onClose();
    router.replace(`/groups/${nuevo.id}` as any);
    return true;
  }

  // Cada toque crearía otro grupo (EXP-4).
  const confirmar = useUnaSolaVez(() => {
    if (!currentUser) return false;
    const yo = currentUser.id;
    if (cierreParaTraspaso(group.id, yo)) return traspasar(yo);
    const lectura = leerAntesDeTraspasar(group.id);
    if (!lectura) return traspasar(yo);
    setLeyendo(true);
    const pedido = turno.current;
    void lectura.then(() => {
      if (turno.current !== pedido) return;
      setLeyendo(false);
      // Otra cuenta no hereda el pedido.
      if (useAuthStore.getState().currentUser?.id === yo) traspasar(yo);
    });
    return true;
  }, visible);

  return { confirmar, leyendo };
}
