import { applyBackup, buildBackup } from '@/src/services/backup';
import { usePersonalStore, currentMonthKey } from '@/src/store/personalStore';
import { useSettingsStore } from '@/src/store/settingsStore';
import { useAuthStore } from '@/src/store/authStore';
import { rehydrateForActiveUser } from '@/src/store/session';
import { flushScopedWrites } from '@/src/store/userScope';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { createStorage } from '@/src/utils/createStorage';
import type { User } from '@/src/types/models';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));

const user = (id: string) => ({ id, name: id, authProvider: 'guest' } as User);
const guardar = (id: string, display: string) => {
  createSecureStorage('personal').set('money_int_v1_done', true);
  createSecureStorage('personal').set(`budget_v1::u:${id}`,
    JSON.stringify({ currency: 'ARS', monthlyAmount: 10_000_000, includeOwedToMe: false }));
  createStorage('settings').set(`display_currency::u:${id}`, display);
};

describe('la moneda del presupuesto por cuenta (T-313)', () => {
  it('cada cuenta migra con SU moneda de pantalla al hidratarse', () => {
    guardar('t313-clp', 'CLP');
    guardar('t313-ars', 'ARS');

    useAuthStore.setState({ currentUser: user('t313-clp') });
    rehydrateForActiveUser();
    expect(usePersonalStore.getState().budget).toMatchObject({ currency: 'CLP', monthlyAmount: 100_000 });

    useAuthStore.setState({ currentUser: user('t313-ars') });
    rehydrateForActiveUser();
    expect(usePersonalStore.getState().budget).toMatchObject({ currency: 'ARS', monthlyAmount: 10_000_000 });

    flushScopedWrites();
    useAuthStore.setState({ currentUser: user('t313-clp') });
    rehydrateForActiveUser();
    expect(usePersonalStore.getState().budget).toMatchObject({ currency: 'CLP', monthlyAmount: 100_000 });
  });

  it('deja guardado el último mes visto, para que el arrastre tenga desde dónde cerrar', () => {
    useAuthStore.setState({ currentUser: user('t313-nuevo') });
    rehydrateForActiveUser();
    flushScopedWrites();
    expect(createSecureStorage('personal').getString('lastSeen_v1::u:t313-nuevo')).toBe(currentMonthKey());
  });

  it('un respaldo viejo restaurado después también se migra', () => {
    useAuthStore.setState({ currentUser: user('t313-rest') });
    rehydrateForActiveUser();
    useSettingsStore.setState({ displayCurrency: 'CLP' });
    const respaldo = buildBackup();
    applyBackup({
      ...respaldo,
      personalBudget: { currency: 'ARS', monthlyAmount: 10_000_000, includeOwedToMe: false },
    });
    expect(usePersonalStore.getState().budget).toMatchObject({ currency: 'CLP', monthlyAmount: 100_000 });
  });
});
