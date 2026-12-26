import type { CurrencyCode } from '@/src/constants/currencies';
import type { Expense, Group } from '@/src/types/models';
import { mismaPersona } from '@/src/store/identityAlias';

/**
 * T-311: qué es un traspaso visto desde los datos. El gasto de traspaso se
 * reconoce por su id (`tra_<grupoNuevo>_<MONEDA>`) y no por un campo nuevo: un
 * campo del núcleo firmado rompería la verificación en la 1.0.7 y la 1.0.9.
 */
const PREFIJO = 'tra_';
/** El grupo nuevo y sus gastos de traspaso se crean en la misma llamada. */
const MARGEN_ALTA_MS = 1_000;

export function idDeTraspaso(groupId: string, currency: CurrencyCode): string {
  return `${PREFIJO}${groupId}_${currency}`;
}

/** El grupo nuevo de un traspaso, si ya está en este teléfono y soy parte. */
export function sucesorPresente(viejo: Group, groups: readonly Group[], me: string): Group | undefined {
  if (!viejo.supersededByGroupId) return undefined;
  return groups.find(g =>
    g.id === viejo.supersededByGroupId && !g.isDeleted && g.memberIds.some(m => mismaPersona(m, me)));
}

export function nacioConElGrupo(e: Expense, sucesor: Group): boolean {
  return e.groupId === sucesor.id && !e.id.startsWith('rec_')
    && Math.abs(e.createdAt - sucesor.createdAt) <= MARGEN_ALTA_MS;
}

/**
 * Traslada deuda, no es consumo: Personal y Métricas lo ignoran. La segunda
 * forma reconoce los hechos hasta la 1.0.9, que tienen id UUID, por haber
 * nacido con el grupo: la fecha de alta sobrevive a una edición, el modo de
 * reparto no.
 */
export function esGastoDeTraspaso(e: Expense, groups: readonly Group[]): boolean {
  if (e.id.startsWith(PREFIJO)) return true;
  if (!groups.some(g => g.supersededByGroupId === e.groupId)) return false;
  const sucesor = groups.find(g => g.id === e.groupId);
  return !!sucesor && nacioConElGrupo(e, sucesor);
}
