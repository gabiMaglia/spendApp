import { useGroupStore } from './groupStore';
import { useArchiveStore } from './archiveStore';
import { useRecurringStore } from './recurringStore';
import type { Group } from '@/src/types/models';

/**
 * La lista de grupos con la que se calculan las deudas (T-375). `quedoAtras` y
 * `cuotaHeredada` leen además el motivo de archivo y las plantillas: la lista
 * cambia de identidad cuando cambia cualquiera de los tres, y las cuentas
 * memorizadas se rehacen. Fuera de React, porque el compilador borra las
 * dependencias que un hook declara y no usa (T-364).
 */
const copias = new WeakMap<Group[], WeakMap<object, WeakMap<object, Group[]>>>();

function copiaPara(groups: Group[], motivos: object, plantillas: object): Group[] {
  let porMotivo = copias.get(groups);
  if (!porMotivo) copias.set(groups, porMotivo = new WeakMap());
  let porPlantillas = porMotivo.get(motivos);
  if (!porPlantillas) porMotivo.set(motivos, porPlantillas = new WeakMap());
  let copia = porPlantillas.get(plantillas);
  if (!copia) porPlantillas.set(plantillas, copia = groups.slice());
  return copia;
}

/** `groups` con la identidad de arriba. Para quien ya trae su propia selección. */
export function useAlDiaParaDeudas(groups: Group[]): Group[] {
  const motivos = useArchiveStore(s => s.reasons);
  const plantillas = useRecurringStore(s => s.recurring);
  return copiaPara(groups, motivos, plantillas);
}

/** La de este instante, para revisar al confirmar un aviso (T-384). */
export function gruposParaDeudasAhora(): Group[] {
  return copiaPara(
    useGroupStore.getState().groups,
    useArchiveStore.getState().reasons,
    useRecurringStore.getState().recurring,
  );
}

export function useGruposParaDeudas(): Group[] {
  return useAlDiaParaDeudas(useGroupStore(s => s.groups));
}
