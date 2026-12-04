import { deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { syncableGroupIds } from '@/src/sync/motor/agendaDePublicacion';
import { groupKeyBytes, useGroupKeyStore } from '@/src/store/groupKeyStore';

/**
 * Los topics de los grupos que este teléfono sincroniza — los mismos que el
 * motor escucha (`syncableGroupIds`), derivados con la época vigente. Es lo que
 * se declara en `register_push`. Un grupo que falla al derivarse se saltea.
 */
export async function topicsDeMisGrupos(): Promise<string[]> {
  const topics: string[] = [];
  for (const id of syncableGroupIds()) {
    try {
      const key = groupKeyBytes(id);
      const record = useGroupKeyStore.getState().getKey(id);
      if (key && record) topics.push(await deriveTopic(key, record.epoch));
    } catch { /* un grupo roto no debe dejar a los demás sin aviso */ }
  }
  return topics;
}
