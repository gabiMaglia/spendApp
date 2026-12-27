import { useMemo, useState } from 'react';
import { metricasDelMes, monedasConDatos, monedaInicial, type MetricasDelMes } from '@/src/algorithms/metricasDelMes';
import { quienPone, gruposConGasto, type FilaQuienPone } from '@/src/algorithms/quienPone';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePersonalStore, currentMonthKey } from '@/src/store/personalStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useAuthStore } from '@/src/store/authStore';
import type { CurrencyCode } from '@/src/constants/currencies';
import { useGruposParaDeudas } from '@/src/store/gruposParaDeudas';

export type EstadoMetricas = {
  mes: string; setMes: (m: string) => void; esMesActual: boolean;
  monedas: CurrencyCode[]; moneda: CurrencyCode | null; setMoneda: (c: CurrencyCode) => void;
  metricas: MetricasDelMes | null;
  grupos: { id: string; name: string; total: number }[];
  grupoId: string | null; setGrupoId: (id: string) => void;
  filasQuienPone: FilaQuienPone[];
};

/** Estado de la vista Métricas (T-308). La selección es local: no se persiste. */
export function useMetricas(): EstadoMetricas {
  const expenses = useExpenseStore(s => s.expenses);
  const personalEntries = usePersonalStore(s => s.entries);
  const budget = usePersonalStore(s => s.budget);
  const groups = useGruposParaDeudas();
  const archivedIds = useArchiveStore(s => s.archivedIds);
  const me = useAuthStore(s => s.currentUser?.id ?? '');

  const [mes, setMes] = useState(currentMonthKey);
  const [monedaElegida, setMoneda] = useState<CurrencyCode | null>(null);
  const [grupoElegido, setGrupoId] = useState<string | null>(null);

  const fuentes = useMemo(
    () => ({ expenses, personalEntries, groups, archivedIds, me }),
    [expenses, personalEntries, groups, archivedIds, me],
  );
  const monedas = useMemo(() => monedasConDatos(fuentes, mes), [fuentes, mes]);
  // Lo elegido a mano se respeta mientras siga teniendo datos en el mes.
  const moneda = monedaElegida && monedas.includes(monedaElegida)
    ? monedaElegida
    : monedaInicial(monedas, budget?.currency ?? null);

  const metricas = useMemo(() => (moneda ? metricasDelMes(fuentes, mes, moneda) : null), [fuentes, mes, moneda]);
  const grupos = useMemo(() => (moneda ? gruposConGasto(fuentes, mes, moneda) : []), [fuentes, mes, moneda]);
  const grupoId = grupoElegido && grupos.some(g => g.id === grupoElegido) ? grupoElegido : (grupos[0]?.id ?? null);
  const filasQuienPone = useMemo(
    () => (moneda && grupoId ? quienPone(expenses, grupoId, mes, moneda, me, groups) : []),
    [expenses, groups, grupoId, mes, moneda, me],
  );

  return {
    mes, setMes, esMesActual: mes === currentMonthKey(),
    monedas, moneda, setMoneda, metricas, grupos, grupoId, setGrupoId, filasQuienPone,
  };
}
