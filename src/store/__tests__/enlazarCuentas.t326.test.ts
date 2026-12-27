/**
 * T-326: al enlazar cuentas se conservan las preferencias, y cada mes queda con
 * un solo arrastre.
 */
import { mergeAccounts } from '../accountLink';
import { useAuthStore } from '../authStore';
import { usePersonalStore } from '../personalStore';
import { useSettingsStore } from '../settingsStore';
import { flushScopedWrites } from '../userScope';
import type { PersonalEntry, User } from '@/src/types/models';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));

const usuario = (id: string): User => ({
  id, name: id, email: '', authProvider: 'google', createdAt: 1, updatedAt: 1, isDeleted: false,
});

function entrar(id: string): void {
  flushScopedWrites();
  useAuthStore.getState().setUser(usuario(id));
  usePersonalStore.getState().hydrate();
  useSettingsStore.getState().hydrate();
}

let n = 0;
let invitado = '';
let cuenta = '';
beforeEach(() => {
  n++;
  invitado = `invitado-${n}`;
  cuenta = `cuenta-${n}`;
});

/** Enlaza y deja hidratada la cuenta destino. */
function enlazar(): void {
  flushScopedWrites();
  mergeAccounts(invitado, cuenta);
  usePersonalStore.getState().hydrate();
  useSettingsStore.getState().hydrate();
}

const NOV = new Date('2026-11-01T12:00:00').getTime();
const DIC = new Date('2026-12-01T12:00:00').getTime();
const arrastre = (id: string, amount: number, over: Partial<PersonalEntry> = {}): PersonalEntry => ({
  id, kind: 'carryover', isPositiveCarryover: true, description: 'Saldo de Octubre de 2026',
  amount, currency: 'ARS', category: 'other', date: NOV, createdAt: 1, updatedAt: 1, isDeleted: false, ...over,
});
const guardar = (...es: PersonalEntry[]) => es.forEach(e => usePersonalStore.getState().addEntry(e));
const vivos = () => usePersonalStore.getState().entries
  .filter(e => e.kind === 'carryover' && !e.isDeleted)
  .map(e => e.amount).sort((a, b) => a - b);

describe('preferencias (ARQ-7)', () => {
  it('una cuenta nueva hereda la skin, la última moneda, las animaciones y lo visto', () => {
    entrar(invitado);
    const s = useSettingsStore.getState();
    s.setSkin('default');
    s.setLastPersonalCurrency('USD');
    s.setReduceAnimations(true);
    s.setActividadVistaHasta(123);
    entrar(cuenta);
    enlazar();
    expect(useSettingsStore.getState()).toMatchObject({
      skin: 'default', lastPersonalCurrency: 'USD', reduceAnimations: true, actividadVistaHasta: 123,
    });
  });

  it('lo que la cuenta ya eligió no se pisa', () => {
    entrar(invitado);
    useSettingsStore.getState().setSkin('default');
    useSettingsStore.getState().setLastPersonalCurrency('USD');
    entrar(cuenta);
    useSettingsStore.getState().setSkin('aero');
    useSettingsStore.getState().setLastPersonalCurrency('EUR');
    enlazar();
    expect(useSettingsStore.getState()).toMatchObject({ skin: 'aero', lastPersonalCurrency: 'EUR' });
  });
});

describe('arrastre del mes (O-3 de T-313)', () => {
  it.each([
    ['con ids al azar', 'azar-a', 'azar-b'],
    ['con el id del mes', 'carry_2026-11', 'carry_2026-11'],
    ['uno de cada versión', 'azar-a', 'carry_2026-11'],
  ])('%s y montos distintos queda uno solo: el de la cuenta', (_caso, idCuenta, idInvitado) => {
    entrar(invitado);
    guardar(arrastre(idInvitado, 700, { updatedAt: 500 }));
    entrar(cuenta);
    guardar(arrastre(idCuenta, 300));
    enlazar();
    expect(vivos()).toEqual([300]);
  });

  it('si la cuenta no tenía el de ese mes, entra el del invitado; los otros meses se suman', () => {
    entrar(invitado);
    guardar(arrastre('azar-b', 700), arrastre('azar-c', 50, { date: DIC }));
    entrar(cuenta);
    guardar(arrastre('azar-a', 300, { date: DIC }));
    enlazar();
    expect(vivos()).toEqual([300, 700]);
  });

  it.each(['azar-b', 'carry_2026-11'])('el que la cuenta borró no vuelve (%s)', id => {
    entrar(invitado);
    guardar(arrastre(id, 700));
    entrar(cuenta);
    guardar(arrastre('carry_2026-11', 300, { isDeleted: true }));
    enlazar();
    expect(vivos()).toEqual([]);
  });

  it('restaurar un respaldo con el id viejo no lo duplica', () => {
    entrar(cuenta);
    guardar(arrastre('carry_2026-11', 300));
    usePersonalStore.getState().mergeEntries([arrastre('azar-a', 300)]);
    expect(vivos()).toEqual([300]);
  });

  it('el mes sale del id, aunque la fecha se lea en otro huso como el mes anterior', () => {
    entrar(cuenta);
    guardar(arrastre('carry_2026-10', 300, { date: new Date('2026-10-01T12:00:00').getTime() }));
    usePersonalStore.getState().mergeEntries([
      arrastre('carry_2026-11', 700, { date: new Date('2026-10-31T23:00:00').getTime() }),
    ]);
    expect(vivos()).toEqual([300, 700]);
  });

  it('los que ya estaban repetidos no se borran solos', () => {
    entrar(cuenta);
    guardar(arrastre('azar-a', 300), arrastre('azar-b', 700));
    usePersonalStore.getState().mergeEntries([arrastre('azar-a', 300)]);
    expect(vivos()).toEqual([300, 700]);
  });
});
