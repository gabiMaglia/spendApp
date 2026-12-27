import { presupuestoConMoneda } from '@/src/store/moneyMigration';
import { usePersonalStore, DEFAULT_BUDGET } from '@/src/store/personalStore';
import { useSettingsStore } from '@/src/store/settingsStore';

/**
 * Migra el presupuesto de la cuenta activa (T-313). Corre con las preferencias
 * ya cargadas (arranque, cambio de cuenta) y tras restaurar un respaldo.
 * Sin presupuesto guardado no escribe nada: un `budget_v1` de relleno impediría
 * adoptar el de la otra cuenta al enlazar.
 */
export function adoptarMonedaDelPresupuesto(): void {
  const { budget, setBudget } = usePersonalStore.getState();
  if (budget === DEFAULT_BUDGET) return;
  const migrado = presupuestoConMoneda(budget, useSettingsStore.getState().displayCurrency);
  if (migrado !== budget) setBudget(migrado);
}
