import { buildBackup, serializeBackup, parseBackup, applyBackup } from '../backup';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useUserStore } from '@/src/store/userStore';
import { usePersonalStore } from '@/src/store/personalStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { useCommentStore } from '@/src/store/commentStore';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useSettingsStore } from '@/src/store/settingsStore';
import { useLangStore } from '@/src/store/langStore';
import { schedulePublish } from '@/src/sync/motor/relayEngine';
import { restaurarAlias } from '@/src/store/identityAlias';
import type { Group, User } from '@/src/types/models';

/** ARQ-3 (T-325): restaurar REEMPLAZA, y lo que vuelve es lo que se exportó (grupos posteriores aparte, T-346). */

jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(),
  anunciarMiTarjeta: jest.fn(),
}));

const base = (id: string) => ({ id, updatedAt: 1_000, createdAt: 1_000, isDeleted: false });

/** Cada colección del backup: su store, leída y agregada por el mismo lugar. */
const COLECCIONES = [
  ['gastos', useExpenseStore, 'expenses'],
  ['pagos', usePaymentStore, 'payments'],
  ['usuarios', useUserStore, 'users'],
  ['movimientos personales', usePersonalStore, 'entries'],
  ['recurrentes', useRecurringStore, 'recurring'],
  ['comentarios', useCommentStore, 'comments'],
] as const;

type StoreSuelto = {
  getState: () => object;
  setState: (s: object) => void;
};

const registros = (store: unknown, campo: string) =>
  ((store as StoreSuelto).getState() as Record<string, { id: string }[]>)[campo]!;

const agregar = (store: unknown, campo: string, id: string) =>
  (store as StoreSuelto).setState({
    [campo]: [...registros(store, campo), { ...base(id), miembros: {}, memberIds: [] }],
  });

beforeEach(() => {
  jest.clearAllMocks();
  COLECCIONES.forEach(([, store, campo]) => (store as unknown as StoreSuelto).setState({ [campo]: [] }));
  useGroupStore.setState({ groups: [] });
  useAuthStore.setState({ currentUser: { ...base('yo'), name: 'Yo', authProvider: 'google' } as User });
  useGroupKeyStore.setState({ keys: [] });
});

// T-346 (PO 2026-12-27): un grupo posterior al export ya no se descarta.
it('conserva los grupos creados después del export', () => {
  agregar(useGroupStore, 'groups', 'exportado');
  const archivo = serializeBackup(buildBackup());
  agregar(useGroupStore, 'groups', 'posterior');
  useGroupKeyStore.getState().ensureKey('posterior');

  applyBackup(parseBackup(archivo));

  expect(registros(useGroupStore, 'groups').map(r => r.id).sort()).toEqual(['exportado', 'posterior']);
});

describe('restaurar reemplaza', () => {
  it.each(COLECCIONES)('descarta los %s agregados después del export', (_nombre, store, campo) => {
    agregar(store, campo, 'exportado');
    const archivo = serializeBackup(buildBackup());
    agregar(store, campo, 'posterior');

    applyBackup(parseBackup(archivo));

    expect(registros(store, campo).map(r => r.id)).toEqual(['exportado']);
  });
});

describe('restaurar devuelve cada preferencia a su valor', () => {
  const TOGGLES = ['notifExpenses', 'notifDeletions', 'notifInvites', 'notifSettlements'] as const;
  const toggles = () => Object.fromEntries(TOGGLES.map(k => [k, useSettingsStore.getState()[k]]));

  const fijar = (valores: Record<(typeof TOGGLES)[number], boolean>) => {
    const s = useSettingsStore.getState();
    s.setNotifExpenses(valores.notifExpenses);
    s.setNotifDeletions(valores.notifDeletions);
    s.setNotifInvites(valores.notifInvites);
    s.setNotifSettlements(valores.notifSettlements);
  };

  const miBackup = () => {
    const yo = { ...base('yo'), name: 'Yo', authProvider: 'google' } as User;
    useAuthStore.setState({ currentUser: yo });
    return serializeBackup(buildBackup());
  };

  // Uno apagado por vez: así ninguno puede heredar el valor de otro.
  it.each(TOGGLES)('con sólo %s apagado, los cuatro avisos vuelven como estaban', apagado => {
    const elegidos = Object.fromEntries(TOGGLES.map(k => [k, k !== apagado])) as Record<(typeof TOGGLES)[number], boolean>;
    fijar(elegidos);
    const archivo = miBackup();
    fijar(Object.fromEntries(TOGGLES.map(k => [k, !elegidos[k]])) as typeof elegidos);

    applyBackup(parseBackup(archivo));

    expect(toggles()).toEqual(elegidos);
  });

  it('moneda, skin e idioma vuelven como estaban', () => {
    useSettingsStore.getState().setDisplayCurrency('EUR');
    useSettingsStore.getState().setSkin('default');
    useLangStore.getState().setLanguage('pt');
    const archivo = miBackup();
    useSettingsStore.getState().setDisplayCurrency('USD');
    useSettingsStore.getState().setSkin('aero');
    useLangStore.getState().setLanguage('en');

    applyBackup(parseBackup(archivo));

    expect(useSettingsStore.getState().displayCurrency).toBe('EUR');
    expect(useSettingsStore.getState().skin).toBe('default');
    expect(useLangStore.getState().choice).toBe('pt');
  });
});

describe('re-entrada a mis grupos', () => {
  it('no me da de alta en un grupo cuya clave el backup no trae', () => {
    const grupo = (id: string) => ({
      ...base(id), name: id, currency: 'ARS', createdById: 'otro',
      miembros: { otro: { estado: 'in', at: 1 } }, memberIds: ['otro'],
    }) as Group;
    useAuthStore.setState({ currentUser: { ...base('yo'), name: 'Yo' } as User });
    useGroupStore.setState({ groups: [grupo('con-clave'), grupo('sin-clave')] });
    useGroupKeyStore.setState({ keys: [{ groupId: 'con-clave', key: 'a'.repeat(64), epoch: 0 }] as never });
    const archivo = serializeBackup(buildBackup());

    applyBackup(parseBackup(archivo));

    expect(useGroupStore.getState().getById('con-clave')!.memberIds).toContain('yo');
    expect(useGroupStore.getState().getById('sin-clave')!.memberIds).toEqual(['otro']);
    expect(schedulePublish).not.toHaveBeenCalledWith('sin-clave', expect.anything(), expect.anything());
  });

  // T-408: el alta es para quien no figura. Si el respaldo me muestra afuera, me
  // sacaron o me fui: volver necesita que me sumen de nuevo.
  const restaurarCon = (miembros: Group['miembros'], aliases: string[] = []) => {
    const grupo = {
      ...base('g'), name: 'g', currency: 'ARS', createdById: 'otro', miembros,
      memberIds: Object.keys(miembros).filter(id => miembros[id]!.estado === 'in'),
    } as Group;
    useAuthStore.setState({ currentUser: { ...base('yo'), name: 'Yo' } as User });
    useGroupStore.setState({ groups: [grupo] });
    useGroupKeyStore.setState({ keys: [{ groupId: 'g', key: 'a'.repeat(64), epoch: 0 }] as never });

    applyBackup({ ...parseBackup(serializeBackup(buildBackup())), aliases });

    return useGroupStore.getState().getById('g')!;
  };
  const otro = { estado: 'in', at: 1 } as const;

  it('no me da de alta en un grupo donde el respaldo me muestra afuera', () => {
    const g = restaurarCon({ otro, yo: { estado: 'out', at: 50 } });

    expect(g.memberIds).toEqual(['otro']);
    expect(g.miembros.yo).toEqual({ estado: 'out', at: 50 });
    expect(schedulePublish).not.toHaveBeenCalled();
  });

  it('tampoco si la que quedó afuera es una identidad mía que sólo conoce el respaldo', () => {
    const g = restaurarCon({ otro, invitado: { estado: 'out', at: 50 } }, ['invitado']);

    expect(g.memberIds).toEqual(['otro']);
    expect(schedulePublish).not.toHaveBeenCalled();
  });

  it('ni si esa identidad sólo la conoce este teléfono', () => {
    useAuthStore.setState({ currentUser: { ...base('yo'), name: 'Yo' } as User });
    restaurarAlias(['invitado']);

    const g = restaurarCon({ otro, invitado: { estado: 'out', at: 50 } });

    expect(g.memberIds).toEqual(['otro']);
    restaurarAlias([]);
  });

  it('una identidad mía afuera no frena el alta si con otra sigo adentro', () => {
    const g = restaurarCon(
      { otro, viejo: { estado: 'out', at: 50 }, invitado: { estado: 'in', at: 60 } }, ['viejo', 'invitado'],
    );

    expect(g.memberIds).toContain('yo');
  });

  it('que otra persona esté afuera no cambia nada', () => {
    expect(restaurarCon({ otro, ajeno: { estado: 'out', at: 50 } }).memberIds).toContain('yo');
  });
});

describe('parseBackup con una colección que no es una lista', () => {
  it.each(['groups', 'expenses', 'payments', 'users', 'personalEntries'])('rechaza %s como objeto', campo => {
    const roto = { ...buildBackup(), [campo]: {} };
    expect(() => parseBackup(JSON.stringify(roto))).toThrow('backup.error_invalid_format');
  });
});
