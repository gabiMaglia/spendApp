import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useAuthStore } from '@/src/store/authStore';
import { usePersonalStore, currentMonthKey } from '@/src/store/personalStore';
import { syncedNow } from '@/src/utils/syncedClock';
import { monthLabel } from '@/src/utils/monthLabel';
import { cerrarMeses } from '@/src/screens/personal/utils/arrastreMensual';
import { ensureRates, readCache, type FxCache } from '@/src/services/fx';
import { ponerRecurrentesAlDia } from '@/src/store/session';
import { trasLaProximaLectura, ultimaLectura } from '@/src/sync/motor/lecturaTerminada';
import type { PersonalEntry } from '@/src/types/models';

/**
 * Al cruzar de mes, arma una entrada "carryover" por cada mes sin cerrar, con
 * su sobrante (o excedido) en la moneda del presupuesto (ADR-005/006, T-313).
 *
 * T-256 · EXCEPCIÓN del PO (2026-11-04) a la regla 7: un mes con movimientos en
 * varias monedas se arrastra convirtiendo todo a la moneda del presupuesto con
 * la cotización del cierre («si convertí y llevá»). Sin cotización se pospone.
 */
export function useMonthRollover(
  lastSeenMonth: string | undefined, movimientos: readonly PersonalEntry[],
) {
  // T-229: el mes anterior se cierra con guardados + derivados (gastos y pagos).
  const movimientosRef = useRef(movimientos);
  useEffect(() => { movimientosRef.current = movimientos; }, [movimientos]);

  const [fx, setFx] = useState<FxCache | null>(() => readCache());
  const pidioRef = useRef<string | null>(null);
  // Un pedido fallido (o sin la moneda) no se repite solo en loop: se reintenta
  // al volver a primer plano, que es cuando suele haber vuelto la red.
  const [intento, setIntento] = useState(0);
  const userId = useAuthStore(s => s.currentUser?.id ?? '');
  // T-387: no se cierra sin haber intentado leer el buzón, al abrir y al volver.
  // `leidoPara` es la cuenta ya leída; `null` mientras se espera.
  const [leidoPara, setLeidoPara] = useState<string | null>(() => (ultimaLectura() ? userId : null));
  const volvio = useRef(false);
  const leido = leidoPara === userId;
  useEffect(() => {
    if (leido) return;
    if (!volvio.current && ultimaLectura()) { setLeidoPara(userId); return; }
    return trasLaProximaLectura(() => setLeidoPara(userId));
  }, [leido, userId]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', estado => {
      if (estado !== 'active') return;
      volvio.current = true;
      setLeidoPara(null);
      pidioRef.current = null;
      setIntento(n => n + 1);
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    const thisMonth = currentMonthKey();
    // Se lee del store: la prop sólo dispara el efecto y puede venir atrasada.
    const { budget, lastSeenMonth: desde, addEntry, setLastSeenMonth } = usePersonalStore.getState();
    if (!desde || desde >= thisMonth || !leido) return;
    // Las cuotas vencidas entran antes del cierre: se vuelve a correr con ellas.
    if (ponerRecurrentesAlDia()) { setIntento(n => n + 1); return; }

    const { arrastres, visto, faltan } = cerrarMeses({
      entries: [...movimientosRef.current, ...usePersonalStore.getState().entries.filter(e => e.isDeleted)],
      desde, hasta: thisMonth, budget, fx,
    });
    for (const a of arrastres) {
      addEntry({
        // El mismo en cualquier teléfono y en cualquier cuenta (T-326).
        id:                  `carry_${a.mes}`,
        kind:                'carryover',
        isPositiveCarryover: a.remaining > 0,
        // Formato fijo: `descripcionDeEntrada` lo traduce al mostrar.
        description:         `Saldo de ${monthLabel(a.cerrado, 'es')}`,
        amount:              Math.abs(a.remaining),
        currency:            budget.currency,
        category:            'other',
        date:                new Date(`${a.mes}-01T12:00:00`).getTime(),
        createdAt:           Date.now(),
        updatedAt:           syncedNow(),
        isDeleted:           false,
      });
    }
    if (visto !== desde) setLastSeenMonth(visto);

    // Sin cotización no se cierra ese mes: se pide una vez y, si llega, el
    // efecto vuelve a correr por el cambio de `fx`.
    const clave = `${userId}:${visto}`;
    if (faltan.length > 0 && pidioRef.current !== clave) {
      pidioRef.current = clave;
      void ensureRates([budget.currency, ...faltan], budget.currency).then(setFx);
    }
  }, [lastSeenMonth, fx, intento, userId, leido]);
}
