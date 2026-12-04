import { deleteAccount, resumePendingDeletion } from '../deleteAccount';
import { subscribeSessionRehydrate } from '@/src/store/session';
import { readJournal, writeJournal, clearJournal } from '@/src/store/deleteJournal';
import { useAuthStore } from '@/src/store/authStore';
import { useUserStore } from '@/src/store/userStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { ensureIdentity, ensureOwnerPledge } from '@/src/store/identityStore';
import { rosterDe } from '@/src/algorithms/roster';
import type { User, Group, Expense, Payment } from '@/src/types/models';

/**
 * T-074 · El borrado de cuenta. **Lo que se testea acá es el ORDEN**, que es lo
 * único que no se puede equivocar:
 *
 *  1. los topics se derivan y se anotan ANTES de borrar, porque salen de claves
 *     que el borrado destruye;
 *  2. **la prenda del buzón se destruye DESPUÉS de purgar, nunca antes.** Al
 *     revés no hay vuelta atrás: sin prenda esos sobres sólo los levanta el TTL
 *     de 30 días (ADR-009 §4·A);
 *  3. sin red, el borrado local **procede igual**. Un borrado que se cuelga
 *     esperando internet no es un borrado, y las tiendas tampoco lo aceptan.
 */

const mockLlamadas: string[] = [];
let mockRespuesta: (topic: string) => unknown = () => ({ ok: true, deleted: 1 });

jest.mock('@/src/sync/adaptadores/supabase/relay', () => ({
  // `signOut` cierra la sesión del directorio de claves y eso pasa por acá: sin
  // este stub, el mock del módulo deja a `directoryAuth` sin cliente y la
  // promesa suelta que dispara tumba al worker de Jest.
  getRelayClient: () => null,
  isRelayConfigured: () => false,
  deleteMyEnvelopes: jest.fn(async (topic: string) => {
    mockLlamadas.push(`delete:${topic}`);
    return mockRespuesta(topic);
  }),
  deleteMyAccount: jest.fn(async () => {
    mockLlamadas.push('cuenta');
    return mockRespuestaCuenta();
  }),
}));

let mockRespuestaCuenta: () => unknown = () => ({ ok: true });

jest.mock('@/src/sync/sesion/directoryAuth', () => ({
  ...jest.requireActual('@/src/sync/sesion/directoryAuth'),
  signOutOfDirectory: jest.fn(async () => { mockLlamadas.push('cerrar-sesion-buzon'); }),
}));

jest.mock('@/src/sync/motor/relayEngine', () => ({
  deviceId: () => 'dev',
  schedulePublish: jest.fn(),
  olvidarCursor: jest.fn(),
  stopRelay: jest.fn(() => { mockLlamadas.push('stop-relay'); }),
  cancelPendingPublishes: jest.fn(),
  reiniciarSyncPorCambioDeCuenta: jest.fn(() => { mockLlamadas.push('reiniciar-sync'); }),
  publishNow: jest.fn(async (groupId: string) => { mockLlamadas.push(`publish:${groupId}`); }),
}));

// T-299: la baja del push necesita la sesión del buzón; tiene que ir antes de borrar la cuenta.
jest.mock('@/src/services/push/iniciarPush', () => ({
  darDeBajaPush: jest.fn(async () => { mockLlamadas.push('baja-push'); }),
}));

jest.mock('../deleteTopics', () => ({
  topicsDeLaCuenta: jest.fn(async () => ['t_grupo', 't_contacto', 't_invite']),
}));

const YO: User = {
  id: 'u1', name: 'Gabriel', email: 'g@x.com', authProvider: 'google',
  createdAt: 1, updatedAt: 1, isDeleted: false,
};

const groupkeys = createSecureStorage('groupkeys');
const auth = createSecureStorage('auth');

function sesion(): void {
  useAuthStore.setState({ currentUser: YO });
  useUserStore.setState({ users: [YO] });
}

/** Deja `known` con las cuentas que se le pasen, como haría el índice real. */
function cuentasConocidas(...ids: string[]): void {
  auth.set('acct::known', JSON.stringify(ids.map(id => ({ accountId: id, label: id }))));
}

beforeEach(() => {
  mockLlamadas.length = 0;
  mockRespuesta = () => ({ ok: true, deleted: 1 });
  mockRespuestaCuenta = () => ({ ok: true });
  groupkeys.clearAll();
  auth.clearAll();
  clearJournal();
  sesion();
  cuentasConocidas('u1');
  ensureIdentity();
  ensureOwnerPledge();
});

describe('el orden, que es lo que no se puede equivocar', () => {
  it('el aviso a los grupos sale ANTES de purgar el buzón', async () => {
    // Al revés, publicar volvería a llenar el buzón recién vaciado.
    useUserStore.setState({ users: [YO] });
    await deleteAccount({ timeoutMs: 200 });

    const primerBorrado = mockLlamadas.findIndex(l => l.startsWith('delete:'));
    const publicaciones = mockLlamadas.filter(l => l.startsWith('publish:')).length;
    if (publicaciones > 0) {
      expect(mockLlamadas.findIndex(l => l.startsWith('publish:'))).toBeLessThan(primerBorrado);
    }
    expect(primerBorrado).toBeGreaterThanOrEqual(0);
  });

  it('el diario se escribe ANTES de la primera llamada al buzón', async () => {
    // Si la app muere en el medio, esto es lo único que puede terminar la purga.
    let diarioAlPrimerBorrado: ReturnType<typeof readJournal> = null;
    mockRespuesta = () => {
      diarioAlPrimerBorrado ??= readJournal();
      return { ok: true, deleted: 1 };
    };

    await deleteAccount({ timeoutMs: 200 });

    expect(diarioAlPrimerBorrado).not.toBeNull();
    expect(diarioAlPrimerBorrado!.accountId).toBe('u1');
  });

  it('LA REGLA DURA: con purga pendiente, la prenda SOBREVIVE', async () => {
    mockRespuesta = () => ({ ok: false, reason: 'network' });

    const r = await deleteAccount({ timeoutMs: 200 });

    expect(r.topicsPendientes).toBe(3);
    expect(r.prendaDestruida).toBe(false);
    expect(groupkeys.getString('owner_secret_v1')).toBeTruthy();
    expect(readJournal()!.pendientes).toHaveLength(3);
  });

  it('con la purga completa y siendo la última cuenta, se destruye todo', async () => {
    const r = await deleteAccount({ timeoutMs: 200 });

    expect(r.topicsPurgados).toBe(3);
    expect(r.prendaDestruida).toBe(true);
    expect(groupkeys.getString('owner_secret_v1')).toBeFalsy();
    expect(groupkeys.getString('identity_v1')).toBeFalsy();
    expect(readJournal()).toBeNull();
  });

  it('con OTRA cuenta viva, la identidad del aparato NO se toca', async () => {
    // Borrarla dejaría a la otra cuenta sin firmar y sin poder purgar SUS
    // sobres nunca más. Es el criterio de aceptación 3.
    cuentasConocidas('u1', 'u2');
    const prendaAntes = groupkeys.getString('owner_secret_v1');

    const r = await deleteAccount({ timeoutMs: 200 });

    expect(r.prendaDestruida).toBe(false);
    expect(groupkeys.getString('owner_secret_v1')).toBe(prendaAntes);
    expect(groupkeys.getString('identity_v1')).toBeTruthy();
    expect(readJournal()).toBeNull();   // pero el diario se cierra igual
  });
});

describe('qué hace con cada respuesta del buzón', () => {
  it('`network` deja el topic pendiente para reintentarlo', async () => {
    mockRespuesta = (t) => (t === 't_contacto' ? { ok: false, reason: 'network' } : { ok: true, deleted: 1 });

    const r = await deleteAccount({ timeoutMs: 200 });

    expect(r.topicsPendientes).toBe(1);
    expect(readJournal()!.pendientes).toEqual(['t_contacto']);
  });

  it('`no_pledge` SACA el topic: reintentarlo no lo va a arreglar nunca', async () => {
    // Es el caso del reinstall: este aparato no tiene con qué probar que lo
    // escribió. Lo levanta el TTL de 30 días y nada más.
    mockRespuesta = (t) => (t === 't_invite' ? { ok: false, reason: 'no_pledge' } : { ok: true, deleted: 1 });

    const r = await deleteAccount({ timeoutMs: 200 });

    expect(r.topicsPendientes).toBe(0);
    expect(r.topicsPurgados).toBe(2);   // el tercero no cuenta como purgado
  });

  it('`not_configured` corta la fase y deja TODO pendiente', async () => {
    // Sin relay no hay nada que purgar; reintentar cada topic es ruido.
    mockRespuesta = () => ({ ok: false, reason: 'not_configured' });

    const r = await deleteAccount({ timeoutMs: 200 });

    expect(r.topicsPendientes).toBe(3);
    expect(mockLlamadas.filter(l => l.startsWith('delete:'))).toHaveLength(1);
  });

  it('una excepción del transporte no frena el borrado', async () => {
    mockRespuesta = () => { throw new Error('boom'); };
    await expect(deleteAccount({ timeoutMs: 200 })).resolves.toMatchObject({ ok: true });
  });
});

describe('sin red', () => {
  it('no se cuelga: termina y deja lo pendiente anotado', async () => {
    // El mock nunca resuelve. El presupuesto de tiempo tiene que ganar.
    const relay = jest.requireMock('@/src/sync/adaptadores/supabase/relay') as { deleteMyEnvelopes: jest.Mock };
    relay.deleteMyEnvelopes.mockImplementationOnce(() => new Promise(() => {}));

    const r = await deleteAccount({ timeoutMs: 60 });

    expect(r.ok).toBe(true);
    expect(r.topicsPendientes).toBeGreaterThan(0);
    expect(groupkeys.getString('owner_secret_v1')).toBeTruthy();
  });

  it('lo local se borra igual aunque el buzón no se haya podido tocar', async () => {
    mockRespuesta = () => ({ ok: false, reason: 'network' });
    await deleteAccount({ timeoutMs: 200 });

    expect(useAuthStore.getState().currentUser).toBeNull();
    expect(auth.getString('current_user')).toBeFalsy();
  });
});

describe('retomar un borrado interrumpido', () => {
  it('sin diario no hace nada y NO toca la red', async () => {
    expect(await resumePendingDeletion()).toBeNull();
    expect(mockLlamadas).toHaveLength(0);
  });

  it('termina la purga y recién ahí destruye la prenda', async () => {
    mockRespuesta = () => ({ ok: false, reason: 'network' });
    await deleteAccount({ timeoutMs: 200 });
    expect(groupkeys.getString('owner_secret_v1')).toBeTruthy();

    mockRespuesta = () => ({ ok: true, deleted: 1 });
    const r = await resumePendingDeletion();

    expect(r!.topicsPendientes).toBe(0);
    expect(r!.prendaDestruida).toBe(true);
    expect(groupkeys.getString('owner_secret_v1')).toBeFalsy();
    expect(readJournal()).toBeNull();
  });

  it('es idempotente: correrla dos veces no cambia nada', async () => {
    mockRespuesta = () => ({ ok: true, deleted: 1 });
    await deleteAccount({ timeoutMs: 200 });

    const a = await resumePendingDeletion();
    const b = await resumePendingDeletion();
    expect(a).toBeNull();
    expect(b).toBeNull();
  });

  it('un diario corrupto se descarta en vez de trabar el arranque', async () => {
    createSecureStorage('auth').set('acct::delete_pending', '{roto');
    expect(await resumePendingDeletion()).toBeNull();
  });
});

describe('T-187 · salida automática de los grupos saldados', () => {
  function miembros(...ids: string[]): Group['miembros'] {
    return Object.fromEntries(ids.map((id, i) => [id, { estado: 'in' as const, at: i }]));
  }
  function group(id: string, over: Partial<Group> = {}): Group {
    return {
      id, updatedAt: 0, isDeleted: false, name: `G-${id}`, memberIds: ['u1', 'u2'],
      miembros: miembros('u1', 'u2'), currency: 'ARS', createdAt: 0, createdById: 'u1',
      ...over,
    };
  }
  function expense(id: string, groupId: string, over: Partial<Expense> = {}): Expense {
    return {
      id, updatedAt: 0, isDeleted: false, groupId, description: `E-${id}`,
      amount: 1000, currency: 'ARS', paidById: 'u1',
      splits: [{ userId: 'u1', amount: 500, isPaid: false }, { userId: 'u2', amount: 500, isPaid: false }],
      splitMode: 'equal', category: 'other', date: 0, createdAt: 0, createdById: 'u1',
      ...over,
    };
  }
  function payment(id: string, groupId: string, over: Partial<Payment> = {}): Payment {
    return {
      id, updatedAt: 0, isDeleted: false, groupId, fromUserId: 'u2', toUserId: 'u1',
      amount: 500, currency: 'ARS', date: 0, createdAt: 0, createdById: 'u2',
      ...over,
    };
  }

  afterEach(() => {
    useGroupStore.setState({ groups: [] });
    useExpenseStore.setState({ expenses: [] });
    usePaymentStore.setState({ payments: [] });
  });

  it('D1 · saldo 0 en todas las monedas: sale del grupo (el roster publicado no me incluye)', async () => {
    useGroupStore.setState({ groups: [group('g1')] });
    useExpenseStore.setState({ expenses: [expense('e1', 'g1')] });
    usePaymentStore.setState({ payments: [payment('p1', 'g1')] }); // salda la deuda

    await deleteAccount({ timeoutMs: 200 });

    const g = useGroupStore.getState().getById('g1')!;
    expect(rosterDe(g.miembros)).not.toContain('u1');
  });

  it('D2 · saldo distinto de cero: sigo como miembro', async () => {
    useGroupStore.setState({ groups: [group('g1')] });
    useExpenseStore.setState({ expenses: [expense('e1', 'g1')] });
    usePaymentStore.setState({ payments: [] }); // u2 todavía debe

    await deleteAccount({ timeoutMs: 200 });

    const g = useGroupStore.getState().getById('g1')!;
    expect(rosterDe(g.miembros)).toContain('u1');
  });

  it('D3 · único miembro del grupo: sale igual', async () => {
    useGroupStore.setState({ groups: [group('g1', { memberIds: ['u1'], miembros: miembros('u1') })] });

    await deleteAccount({ timeoutMs: 200 });

    const g = useGroupStore.getState().getById('g1')!;
    expect(rosterDe(g.miembros)).not.toContain('u1');
  });

  it('D4 · sin red: la baja queda local igual (el borrado no se cuelga)', async () => {
    mockRespuesta = () => ({ ok: false, reason: 'network' });
    useGroupStore.setState({ groups: [group('g1')] });
    useExpenseStore.setState({ expenses: [expense('e1', 'g1')] });
    usePaymentStore.setState({ payments: [payment('p1', 'g1')] });

    const r = await deleteAccount({ timeoutMs: 200 });

    expect(r.ok).toBe(true);
    const g = useGroupStore.getState().getById('g1')!;
    expect(rosterDe(g.miembros)).not.toContain('u1');
  });
});

describe('sin sesión', () => {
  it('no hay nada que borrar y no se escribe diario', async () => {
    useAuthStore.setState({ currentUser: null });
    const r = await deleteAccount({ timeoutMs: 200 });

    expect(r).toMatchObject({ topicsPurgados: 0, topicsPendientes: 0 });
    expect(readJournal()).toBeNull();
    expect(mockLlamadas).toHaveLength(0);
  });
});

describe('el diario', () => {
  it('se actualiza topic por topic, no al final', async () => {
    // Si sólo se escribiera al final, una app que muere en el medio repetiría
    // todo lo hecho.
    const vistos: number[] = [];
    mockRespuesta = () => {
      vistos.push(readJournal()?.pendientes.length ?? -1);
      return { ok: true, deleted: 1 };
    };

    await deleteAccount({ timeoutMs: 500 });

    expect(vistos).toEqual([3, 2, 1]);
  });

  it('sobrevive al barrido del scope: vive sin scope a propósito', async () => {
    mockRespuesta = () => ({ ok: false, reason: 'network' });
    await deleteAccount({ timeoutMs: 200 });
    // El barrido ya corrió (fase 3) y el diario sigue.
    expect(readJournal()).not.toBeNull();
  });
});

describe('lo que el barrido por sufijo NO alcanza', () => {
  it('borra el contador diario del tier, que lleva el id en el medio', async () => {
    const tier = require('@/src/utils/createStorage').createStorage('tier') as { set: (k: string, v: string) => void; getString: (k: string) => string | undefined };
    tier.set('expense_count_u1_2026-09-05', '3');
    tier.set('expense_count_u2_2026-09-05', '7');

    await deleteAccount({ timeoutMs: 200 });

    expect(tier.getString('expense_count_u1_2026-09-05')).toBeFalsy();
    expect(tier.getString('expense_count_u2_2026-09-05')).toBe('7');   // la otra cuenta no
  });

  it('borra el registro de errores al irse la ÚLTIMA cuenta (T-078)', async () => {
    // El diagnóstico es del APARATO: no lleva el sufijo `::u:`, así que el
    // barrido de la fase 3 no lo ve. Un stack trace guardado puede nombrar
    // cualquier cosa que hubiera en memoria, así que no puede sobrevivir al
    // borrado de la última cuenta.
    const { recordError, listErrors } = require('../errorLog') as typeof import('../errorLog');
    recordError({ message: 'algo se rompió antes', fatal: true });
    expect(listErrors()).toHaveLength(1);

    await deleteAccount({ timeoutMs: 200 });

    expect(listErrors()).toEqual([]);
  });

  it('pero NO lo borra si queda otra cuenta en el aparato', async () => {
    // La identidad del aparato tampoco se destruye en ese caso, y el
    // diagnóstico sigue el mismo criterio: es del teléfono, no de la cuenta.
    cuentasConocidas('u1', 'u2');
    const { recordError, listErrors } = require('../errorLog') as typeof import('../errorLog');
    recordError({ message: 'algo se rompió antes', fatal: true });

    await deleteAccount({ timeoutMs: 200 });

    expect(listErrors()).toHaveLength(1);
  });

  it('saca la cuenta del índice de identidad, o revive con el mismo id', async () => {
    auth.set('acct::p:google:123', 'u1');
    auth.set('acct::e:g@x.com', 'u1');
    auth.set('acct::p:apple:999', 'u2');

    await deleteAccount({ timeoutMs: 200 });

    expect(auth.getString('acct::p:google:123')).toBeFalsy();
    expect(auth.getString('acct::e:g@x.com')).toBeFalsy();
    expect(auth.getString('acct::p:apple:999')).toBe('u2');   // la de la otra cuenta queda
  });
});

/**
 * Auditoría pre-tiendas 2026-09-29 (B-1): la cuenta también se borra en el
 * servidor (`delete_my_account`: usuario de Supabase, `device_keys` y cuotas).
 * Necesita la sesión del buzón, así que va después de purgar los sobres y, si
 * no hay red, la sesión NO se cierra: se conserva para reintentar al arrancar.
 */
describe('la cuenta también se borra del servidor (B-1)', () => {
  it('se borra después de purgar el buzón, y con eso se cierra la sesión', async () => {
    await deleteAccount({ timeoutMs: 200 });
    const ultimaPurga = mockLlamadas.map(l => l.startsWith('delete:')).lastIndexOf(true);
    const cuenta = mockLlamadas.indexOf('cuenta');
    expect(cuenta).toBeGreaterThan(ultimaPurga);
    expect(mockLlamadas.indexOf('cerrar-sesion-buzon')).toBeGreaterThan(cuenta);
    expect(readJournal()).toBeNull();
  });

  it('sin red: el borrado local sigue, la sesión del buzón se conserva y queda pendiente', async () => {
    mockRespuestaCuenta = () => ({ ok: false, reason: 'network' });
    await deleteAccount({ timeoutMs: 200 });

    expect(useAuthStore.getState().currentUser).toBeNull();
    expect(mockLlamadas).not.toContain('cerrar-sesion-buzon');
    expect(readJournal()).toMatchObject({ cuentaEnServidor: 'pendiente' });
  });

  it('al arrancar con red, se reintenta, se cierra la sesión y se limpia el diario', async () => {
    mockRespuestaCuenta = () => ({ ok: false, reason: 'network' });
    await deleteAccount({ timeoutMs: 200 });
    mockLlamadas.length = 0;
    mockRespuestaCuenta = () => ({ ok: true });

    await resumePendingDeletion();

    expect(mockLlamadas).toEqual(['baja-push', 'cuenta', 'cerrar-sesion-buzon']);
    expect(readJournal()).toBeNull();
  });

  it('sin relay configurado no hay cuenta que borrar: no queda pendiente', async () => {
    mockRespuestaCuenta = () => ({ ok: false, reason: 'not_configured' });
    await deleteAccount({ timeoutMs: 200 });
    expect(readJournal()).toBeNull();
  });
});

/**
 * T-265 (auditoría): matar la app durante las esperas de red dejaba una cuenta
 * viva a medio borrar, y al reanudar se podía destruir la identidad de otra.
 */
describe('T-265 · el borrado interrumpido se termina', () => {
  it('la sesión sigue viva durante la red (la necesita deleteMyAccount) y se cierra al final', async () => {
    let sesionAlPrimerBorrado: unknown = 'sin-medir';
    mockRespuesta = () => {
      if (sesionAlPrimerBorrado === 'sin-medir') sesionAlPrimerBorrado = useAuthStore.getState().currentUser;
      return { ok: true, deleted: 1 };
    };
    await deleteAccount({ timeoutMs: 200 });
    expect(sesionAlPrimerBorrado).not.toBeNull();
    expect(useAuthStore.getState().currentUser).toBeNull();
  });

  it('reanudar con la sesión viva (app matada antes de la fase 3) borra lo local y cierra sesión', async () => {
    const fantasma = { ...YO, name: 'Cuenta borrada', deletedAt: 5 };
    useAuthStore.setState({ currentUser: fantasma });
    auth.set('current_user', JSON.stringify(fantasma));
    writeJournal({ accountId: 'u1', pendientes: ['t_grupo'], purgados: 0, ultimaCuenta: true, startedAt: 1 });

    await resumePendingDeletion();

    expect(useAuthStore.getState().currentUser).toBeNull();
    expect(auth.getString('current_user')).toBeFalsy();
    expect(readJournal()).toBeNull();
  });

  it('reanudar no cierra la sesión de OTRA cuenta que entró después', async () => {
    useAuthStore.setState({ currentUser: { ...YO, id: 'u2' } });
    writeJournal({ accountId: 'u1', pendientes: [], purgados: 3, ultimaCuenta: true, startedAt: 1 });

    await resumePendingDeletion();

    expect(useAuthStore.getState().currentUser?.id).toBe('u2');
  });

  it('reanudar NO destruye la identidad si otra cuenta la sigue usando', async () => {
    cuentasConocidas('u1', 'u2');
    writeJournal({ accountId: 'u1', pendientes: [], purgados: 3, ultimaCuenta: true, startedAt: 1 });
    const prendaAntes = groupkeys.getString('owner_secret_v1');

    const r = await resumePendingDeletion();

    expect(r!.prendaDestruida).toBe(false);
    expect(groupkeys.getString('owner_secret_v1')).toBe(prendaAntes);
  });

  it('reanudar NO destruye la identidad si hay un invitado con sesión (no figura en el índice)', async () => {
    useAuthStore.setState({ currentUser: { ...YO, id: 'g1', authProvider: 'guest' } });
    writeJournal({ accountId: 'u1', pendientes: [], purgados: 3, ultimaCuenta: true, startedAt: 1 });

    const r = await resumePendingDeletion();

    expect(r!.prendaDestruida).toBe(false);
    expect(groupkeys.getString('owner_secret_v1')).toBeTruthy();
  });

  it('reanudar dos veces es idempotente', async () => {
    writeJournal({ accountId: 'u1', pendientes: [], purgados: 3, ultimaCuenta: true, startedAt: 1 });
    await resumePendingDeletion();
    expect(await resumePendingDeletion()).toBeNull();
  });
});

describe('T-299 · el push se da de baja ANTES de borrar la cuenta del servidor', () => {
  it('unregister_push corre antes que delete_my_account', async () => {
    await deleteAccount({ timeoutMs: 200 });
    expect(mockLlamadas).toContain('baja-push');
    expect(mockLlamadas.indexOf('baja-push')).toBeLessThan(mockLlamadas.indexOf('cuenta'));
  });

  it('también en el reintento al arrancar, antes de borrar la cuenta', async () => {
    writeJournal({
      accountId: 'u1', pendientes: [], purgados: 0, ultimaCuenta: false, startedAt: 1,
      cuentaEnServidor: 'pendiente',
    });
    await resumePendingDeletion();
    expect(mockLlamadas.indexOf('baja-push')).toBeGreaterThanOrEqual(0);
    expect(mockLlamadas.indexOf('baja-push')).toBeLessThan(mockLlamadas.indexOf('cuenta'));
  });

  it('una baja que se cuelga no frena el borrado de la cuenta', async () => {
    const { darDeBajaPush } = jest.requireMock('@/src/services/push/iniciarPush') as { darDeBajaPush: jest.Mock };
    darDeBajaPush.mockImplementationOnce(() => new Promise(() => {}));
    await deleteAccount({ timeoutMs: 200 });
    expect(mockLlamadas).toContain('cuenta');
  });
});

describe('T-265 · la sesión sobrevive hasta que el servidor borró la cuenta (QA D1)', () => {
  it('con el coordinador de sesión montado, deleteMyAccount corre ANTES de que la sesión se reinicie', async () => {
    const unsub = subscribeSessionRehydrate();
    try {
      await deleteAccount({ timeoutMs: 200 });
      expect(mockLlamadas).toContain('cuenta');
      expect(mockLlamadas.indexOf('reiniciar-sync')).toBeGreaterThan(mockLlamadas.indexOf('cuenta'));
    } finally { unsub(); }
  });

  it('lo local (storage) ya está barrido durante la espera de red, aunque la sesión siga', async () => {
    auth.set('profile::u:u1', JSON.stringify(YO));
    let perfilEnLaPurga: string | undefined = 'sin-medir';
    mockRespuesta = () => {
      if (perfilEnLaPurga === 'sin-medir') perfilEnLaPurga = auth.getString('acct::p:google:123');
      return { ok: true, deleted: 1 };
    };
    auth.set('acct::p:google:123', 'u1');
    await deleteAccount({ timeoutMs: 200 });
    expect(perfilEnLaPurga).toBeFalsy();
  });

  it('«sin sesión» en el PRIMER intento no prueba que la cuenta no exista: queda pendiente', async () => {
    mockRespuestaCuenta = () => ({ ok: false, reason: 'network', detail: 'delete_my_account: sin sesión' });
    await deleteAccount({ timeoutMs: 200 });
    expect(readJournal()).toMatchObject({ cuentaEnServidor: 'pendiente' });
  });

  it('«sin sesión» en un REINTENTO tampoco la da por borrada: sigue pendiente', async () => {
    mockRespuestaCuenta = () => ({ ok: false, reason: 'network' });
    await deleteAccount({ timeoutMs: 200 });
    mockRespuestaCuenta = () => ({ ok: false, reason: 'network', detail: 'delete_my_account: sin sesión' });
    await resumePendingDeletion();
    expect(readJournal()).toMatchObject({ cuentaEnServidor: 'pendiente', intentosSinSesion: 1 });
  });

  it('con «sin sesión» repetido se abandona con tope, dejando constancia (nunca «borrada»)', async () => {
    mockRespuestaCuenta = () => ({ ok: false, reason: 'network', detail: 'delete_my_account: sin sesión' });
    await deleteAccount({ timeoutMs: 200 });
    for (let i = 0; i < 6; i++) await resumePendingDeletion();
    expect(readJournal()).toBeNull();
    const { listErrors } = jest.requireActual('../errorLog') as typeof import('../errorLog');
    expect(listErrors().some(e => /abandonada/.test(e.message))).toBe(true);
  });

  it('D2 · un invitado que entra durante la espera de red NO pierde la identidad', async () => {
    mockRespuesta = () => {
      useAuthStore.setState({ currentUser: { ...YO, id: 'g1', authProvider: 'guest' } });
      return { ok: true, deleted: 1 };
    };
    const r = await deleteAccount({ timeoutMs: 200 });
    expect(r.prendaDestruida).toBe(false);
    expect(groupkeys.getString('owner_secret_v1')).toBeTruthy();
  });
});

describe('T-265 · el scope barrido no resucita durante la espera (QA D3)', () => {
  const { bucketsAbiertos } = jest.requireActual('@/src/utils/createStorage') as typeof import('@/src/utils/createStorage');
  const { useGroupKeyStore } = jest.requireActual('@/src/store/groupKeyStore') as typeof import('@/src/store/groupKeyStore');
  const { flushScopedWrites } = jest.requireActual('@/src/store/userScope') as typeof import('@/src/store/userScope');

  function clavesDelScope(uid: string): string[] {
    const out: string[] = [];
    for (const b of bucketsAbiertos().values()) {
      for (const k of b.getAllKeys()) if (k.endsWith(`::u:${uid}`)) out.push(k);
    }
    return out;
  }
  function grupoNuevo(id: string): Group {
    return {
      id, name: 'G', memberIds: ['u1'], currency: 'ARS',
      miembros: { u1: { estado: 'in', at: 0 } }, createdAt: 0, createdById: 'u1', updatedAt: 0, isDeleted: false,
    } as Group;
  }
  function escrituraDuranteLaEspera() {
    useGroupStore.getState().addGroup(grupoNuevo('gx'));
    flushScopedWrites();
    useGroupKeyStore.getState().ensureKey('gx');
    enLaVentana.push(...clavesDelScope('u1'));
  }
  const enLaVentana: string[] = [];
  beforeEach(() => { enLaVentana.length = 0; });

  it('deleteAccount: lo guardado durante la red no deja claves ::u:<uid> y se detiene el sync', async () => {
    mockRespuesta = () => { escrituraDuranteLaEspera(); return { ok: true, deleted: 1 }; };
    await deleteAccount({ timeoutMs: 200 });
    expect(enLaVentana).toEqual([]);   // ni siquiera mientras dura la espera
    expect(clavesDelScope('u1')).toEqual([]);
    expect(mockLlamadas.indexOf('stop-relay')).toBeGreaterThanOrEqual(0);
    expect(mockLlamadas.indexOf('stop-relay')).toBeLessThan(mockLlamadas.findIndex(l => l.startsWith('delete:')));
  });

  it('resumePendingDeletion: ídem, con el sync de la cuenta detenido antes del barrido', async () => {
    writeJournal({ accountId: 'u1', pendientes: ['t_grupo'], purgados: 0, ultimaCuenta: false, startedAt: 1 });
    mockRespuesta = () => { escrituraDuranteLaEspera(); return { ok: true, deleted: 1 }; };
    await resumePendingDeletion();
    expect(clavesDelScope('u1')).toEqual([]);
    expect(mockLlamadas[0]).toBe('stop-relay');
  });

  it('el congelado se libera: la misma cuenta, si vuelve a entrar, puede escribir su scope', async () => {
    await deleteAccount({ timeoutMs: 200 });
    useAuthStore.setState({ currentUser: { ...YO } });
    useGroupStore.getState().addGroup(grupoNuevo('gy'));
    flushScopedWrites();
    expect(clavesDelScope('u1').length).toBeGreaterThan(0);
  });
});
