import { presupuestoConMoneda } from '@/src/store/moneyMigration';
import { adoptarMonedaDelPresupuesto } from '@/src/services/monedaDelPresupuesto';
import { usePersonalStore, DEFAULT_BUDGET } from '@/src/store/personalStore';
import { useSettingsStore } from '@/src/store/settingsStore';
import { useAuthStore } from '@/src/store/authStore';
import type { PersonalBudget, User } from '@/src/types/models';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));

// 100.000 tipeados en la hoja vieja = 10.000.000 centavos de ARS.
const viejo: PersonalBudget = { currency: 'ARS', monthlyAmount: 10_000_000, includeOwedToMe: true };

describe('presupuestoConMoneda (T-313)', () => {
  it('CLP y PYG conservan el número tipeado (divide por 100)', () => {
    expect(presupuestoConMoneda(viejo, 'CLP'))
      .toEqual({ currency: 'CLP', monthlyAmount: 100_000, includeOwedToMe: true, currencyChosen: true });
    expect(presupuestoConMoneda(viejo, 'PYG').monthlyAmount).toBe(100_000);
  });

  it('en monedas de dos decimales el entero no cambia', () => {
    expect(presupuestoConMoneda(viejo, 'USD')).toMatchObject({ currency: 'USD', monthlyAmount: 10_000_000 });
  });

  it('con pantalla en ARS sólo queda marcado', () => {
    expect(presupuestoConMoneda(viejo, 'ARS')).toEqual({ ...viejo, currencyChosen: true });
  });

  it('es idempotente: un presupuesto ya marcado no se toca aunque cambie la pantalla', () => {
    const marcado = presupuestoConMoneda(viejo, 'ARS');
    expect(presupuestoConMoneda(marcado, 'CLP')).toBe(marcado);
    const clp = presupuestoConMoneda(viejo, 'CLP');
    expect(presupuestoConMoneda(clp, 'CLP')).toBe(clp);
  });

  it('una moneda distinta de ARS ya fue elegida por una versión nueva', () => {
    const b: PersonalBudget = { currency: 'CLP', monthlyAmount: 5000, includeOwedToMe: false };
    expect(presupuestoConMoneda(b, 'USD')).toEqual({ ...b, currencyChosen: true });
  });
});

describe('adoptarMonedaDelPresupuesto', () => {
  beforeEach(() => {
    useAuthStore.setState({ currentUser: { id: 'ana', name: 'Ana' } as User });
    useSettingsStore.setState({ displayCurrency: 'CLP' });
    usePersonalStore.setState({ budget: viejo });
  });

  it('migra una vez y no repite', () => {
    adoptarMonedaDelPresupuesto();
    adoptarMonedaDelPresupuesto();
    expect(usePersonalStore.getState().budget).toMatchObject({ currency: 'CLP', monthlyAmount: 100_000 });
    useSettingsStore.setState({ displayCurrency: 'USD' });
    adoptarMonedaDelPresupuesto();
    expect(usePersonalStore.getState().budget.currency).toBe('CLP');
  });

  it('sin presupuesto guardado no escribe nada', () => {
    usePersonalStore.setState({ budget: DEFAULT_BUDGET });
    adoptarMonedaDelPresupuesto();
    expect(usePersonalStore.getState().budget).toBe(DEFAULT_BUDGET);
  });
});
