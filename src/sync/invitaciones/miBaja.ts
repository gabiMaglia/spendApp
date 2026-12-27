import { esYo } from '@/src/store/identityAlias';
import type { Group } from '@/src/types/models';

/** Desde cuándo figuro afuera en mi copia del grupo; 0 si no figuro afuera. */
export function miBajaEn(group: Group | undefined): number {
  return Math.max(0, ...Object.entries(group?.miembros ?? {})
    .filter(([id, m]) => esYo(id) && m.estado === 'out')
    .map(([, m]) => m.at));
}
