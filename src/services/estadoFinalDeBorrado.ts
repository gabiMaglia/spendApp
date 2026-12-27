import type { Group, User } from '@/src/types/models';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupKeyStore, groupKeyBytes } from '@/src/store/groupKeyStore';
import { ensureIdentity } from '@/src/store/identityStore';
import { deriveTopic, sealEnvelope } from '@/src/sync/nucleo/envelopeCrypto';
import { signEnvelope } from '@/src/sync/nucleo/envelopeSign';
import { excesoDe } from '@/src/sync/nucleo/topes';
import * as adaptador from '@/src/sync/adaptadores/hushsplit/adaptadorHushSplit';
import { syncedNow } from '@/src/utils/syncedClock';
import { misIdentidades } from '@/src/store/identityAlias';
import { useUserStore } from '@/src/store/userStore';
import { borradasAcaEntre } from './cuentasBorradas';

/**
 * El último sobre de cada grupo (T-314): todo lo que este teléfono tiene del
 * grupo más MIS perfiles ya anonimizados, sellado y listo para publicar después de
 * la purga. Vence solo con el TTL de 30 días.
 *
 * Es el mismo `SyncDelta` de siempre, así que 1.0.7 y 1.0.9 lo entienden.
 * Va además una variante `sinPerfil`, sólo datos: es la que se manda antes de
 * purgar y la que se repone si la cuenta vuelve a entrar (T-395).
 *
 * De perfiles van sólo los míos (y los de cuentas que ya borré en este
 * teléfono, T-352): los de los demás los publican ellos, y el
 * buzón no tiene por qué guardar sus nombres 30 días. Va también en los grupos
 * de los que acabo de salir — `armar` sólo manda perfiles de miembros.
 */

/** Texto plano por sobre: en base64 entra holgado en el tope de 1 MB. */
const MAX_BYTES_POR_SOBRE = 600_000;

export async function estadosFinales(accountId: string, nombre: string) {
  const finales: Record<string, string[]> = {};
  const sinPerfil: Record<string, string[]> = {};
  for (const { groupId, epoch } of useGroupKeyStore.getState().keys) {
    try {
      const key = groupKeyBytes(groupId);
      if (!key || key.length === 0) continue;

      const doc = adaptador.armar(groupId, accountId);
      if ((doc.groups ?? []).length === 0) continue;   // grupo del que no tengo copia
      // También mis ids viejos que figuren en el grupo: los demás guardan un
      // perfil con nombre por cada uno.
      const enElGrupo = (doc.groups![0] as Group).miembros ?? {};
      const mios = [accountId, ...misIdentidades().filter(id => id !== accountId && id in enElGrupo)];
      const antes = await borradasAcaEntre(Object.keys(enElGrupo).filter(id => !mios.includes(id)));
      doc.users = [...mios, ...antes].map(id => perfilAnonimo(id, nombre));

      const sigo = (doc.groups![0] as Group).memberIds?.some(id => mios.includes(id)) ?? false;
      const { privateKey } = ensureIdentity();
      const sellar = (d: adaptador.Documento) => enPedazos(d, accountId)
        .map(delta => signEnvelope(sealEnvelope(key, JSON.stringify(delta)), privateKey));
      const topic = await deriveTopic(key, epoch);
      finales[topic] = sellar(doc);
      // Si me fui del grupo, sin mi salida: cancelado el borrado, no debe llegar.
      sinPerfil[topic] = sellar({ ...doc, users: [], ...(sigo ? {} : { groups: [] }) });
    } catch { /* un grupo que no se arma no puede frenar el borrado */ }
  }
  return { finales, sinPerfil };
}

function perfilAnonimo(id: string, nombre: string): User {
  const guardado = useUserStore.getState().getUserById(id) ?? useAuthStore.getState().currentUser!;
  const ahora = syncedNow();
  return {
    id, name: nombre, email: '', avatar: null,
    authProvider: guardado.authProvider, createdAt: guardado.createdAt,
    deletedAt: ahora, updatedAt: ahora, isDeleted: false,
  };
}

/**
 * Corta en orden de dependencia (`adaptador.campos`): grupo y perfil viajan
 * juntos en el primero, que es lo que hace que quien me da de baja al leerlo
 * igual acepte el perfil.
 */
function enPedazos(doc: adaptador.Documento, fromUserId: string): unknown[] {
  const pedazos: Record<string, unknown>[] = [];
  let actual: Record<string, unknown[]> = {};
  let bytes = 0;
  const cerrar = () => {
    pedazos.push({ ...adaptador.envolver('groups', [], fromUserId), ...actual });
    actual = {};
    bytes = 0;
  };

  for (const campo of adaptador.campos) {
    for (const registro of doc[campo] ?? []) {
      if (excesoDe(registro) !== null) continue;
      // ×2 cubre lo que no es ASCII sin medir byte por byte.
      const peso = JSON.stringify(registro).length * 2;
      if (bytes > 0 && bytes + peso > MAX_BYTES_POR_SOBRE) cerrar();
      (actual[campo] ??= []).push(registro);
      bytes += peso;
    }
  }
  if (bytes > 0) cerrar();
  return pedazos;
}
