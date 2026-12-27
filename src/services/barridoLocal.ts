/**
 * El barrido del teléfono al borrar la cuenta (T-074; salió de
 * `deleteAccount.ts` por el tope de líneas).
 */
import { useAuthStore, forgetAccount, proveedoresDeCuenta, invitadoDelAparato } from '@/src/store/authStore';
import { barrerScope, olvidarFusionesDe, ALIAS_BASE } from '@/src/store/accountLink';
import { purgeUser } from '@/src/store/tierStore';
import { discardScopedWrites, congelarScope, liberarScope } from '@/src/store/userScope';
import { topicsPublicadosPor, olvidarTopicsPublicados } from '@/src/sync/adaptadores/supabase/topicsPublicados';
import { esYo } from '@/src/store/identityAlias';
import { createSecureStorage } from '@/src/utils/secureStorage';

export function intentar(fn: () => void): void {
  try { fn(); } catch { /* ningún paso puede impedir los siguientes */ }
}

/**
 * Las identidades que son sólo de esta cuenta: el invitado que enlazó y las
 * cuentas de proveedor que se fundieron en ella (T-359). Las que otra cuenta
 * del teléfono también tiene como propias, o siguen siendo una cuenta aparte,
 * no entran. Se calcula ANTES de barrer: la lista vive en el scope de la cuenta.
 */
export function identidadesEnlazadas(accountId: string): string[] {
  const auth = createSecureStorage('auth');
  const prefijo = `${ALIAS_BASE}::u:`;
  const lista = (cuenta: string): string[] => {
    try {
      const v = JSON.parse(auth.getString(prefijo + cuenta) ?? '[]');
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  };
  const candidatas = new Set([...lista(accountId), ...proveedoresDeCuenta(accountId)]);
  candidatas.delete(accountId);
  const deOtras = new Set(
    auth.getAllKeys()
      .filter(k => k.startsWith(prefijo))
      .map(k => k.slice(prefijo.length))
      .filter(cuenta => cuenta !== accountId && !candidatas.has(cuenta))
      .flatMap(lista),
  );
  // El invitado que hoy está en el teléfono sigue siendo alguien: se pudo
  // contestar «No sumar» (B-1). Y si algún proveedor lleva a él, es una cuenta.
  return [...candidatas].filter(
    id => !deOtras.has(id) && id !== invitadoDelAparato() && proveedoresDeCuenta(id).length === 0,
  );
}

/** Todo lo que lleva el id de la cuenta o el de sus identidades, de todos los buckets. */
export function borrarLoLocal(accountId: string, enlazadas: readonly string[]): void {
  const ids = [accountId, ...enlazadas];
  // -1 · congelar el scope: la sesión sigue viva durante la red y nada que se
  //      guarde mientras tanto puede resucitar lo que se barre acá.
  intentar(() => congelarScope(accountId));
  // 0 · escrituras diferidas (T-156) ANTES que nada: una que vaciara después
  //     del barrido resucitaría el dato que se acaba de borrar.
  intentar(() => discardScopedWrites());
  // El registro de topics es del aparato: se van los de esta cuenta, que ya
  // están en el diario.
  intentar(() => olvidarTopicsPublicados(topicsPublicadosPor(uid => ids.includes(uid) || esYo(uid))));
  // La de la cuenta va al final: su lista de alias es la que nombra a las otras.
  for (const id of [...enlazadas, accountId]) {
    // 1 · lo que lleva el sufijo `::u:` — la misma función que usa la purga de
    //     fusiones, no una copia (T-057).
    intentar(() => barrerScope(id));
    // 2 · el contador del tier: lleva el id EN EL MEDIO de la clave y el
    //     barrido por sufijo no lo ve.
    intentar(() => purgeUser(id));
    // 3 · el índice de identidad, o la cuenta «borrada» revive con el mismo id.
    intentar(() => forgetAccount(id));
    // 4 · el log de fusiones, que es una lista sin scope.
    intentar(() => olvidarFusionesDe(id));
  }
}

/**
 * La sesión — sólo si sigue siendo la de esta cuenta (al reanudar pudo haber
 * entrado otra). `conservarSesionDelBuzon` si la cuenta del servidor sigue
 * pendiente: el reintento al arrancar la necesita.
 */
export function cerrarSesionDe(accountId: string, conservarSesionDelBuzon: boolean): void {
  intentar(() => {
    if (useAuthStore.getState().currentUser?.id !== accountId) return;
    useAuthStore.getState().signOut({ conservarSesionDelBuzon });
  });
  // Último barrido, ya sin sesión: lo diferido que se armó durante la espera y
  // lo que haya escapado se va, y recién ahí se descongela.
  intentar(() => discardScopedWrites());
  intentar(() => barrerScope(accountId));
  intentar(() => liberarScope(accountId));
}
