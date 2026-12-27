/**
 * T-345: una cuota que otro creó en el grupo viejo antes de enterarse del
 * traspaso no puede sumar además de la del grupo nuevo.
 */
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), announceGroupToContacts: jest.fn(), startRelay: jest.fn(),
  deviceId: () => 'dev', reiniciarSyncPorCambioDeCuenta: jest.fn(), anunciarMiTarjeta: jest.fn(),
}));

import { act, renderHook } from '@testing-library/react-native';
import { applyDueRecurring } from '@/src/store/session';
import { unirMovimientos } from '@/src/algorithms/unirMovimientos';
import { purgarGrupoLocalmente } from '@/src/services/salirDelGrupo';
import { usePersonalStore } from '@/src/store/personalStore';
import { useMovimientosPersonales } from '@/src/screens/personal/hooks/useMovimientosPersonales';
import { movimientosDerivados, derivadosDelGrupo } from '@/src/algorithms/movimientosDerivados';
import { cuotaHeredada, tieneHeredera, yaContadaPorHeredera } from '@/src/algorithms/cuotasHeredadas';
import { completarTraspasoCortado } from '@/src/services/recurrentesDelTraspaso';
import { useGroupsTotalBalance } from '@/src/store/selectoresDeDeuda';
import { envolver } from '@/src/sync/adaptadores/hushsplit/adaptadorHushSplit';
import * as userScope from '@/src/store/userScope';
import { traspasarGrupo } from '@/src/services/groupTraspaso';
import { metricasDelMes } from '@/src/algorithms/metricasDelMes';
import { gruposConGasto } from '@/src/algorithms/quienPone';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { flushScopedWrites } from '@/src/store/userScope';
import { createSecureStorage } from '@/src/utils/secureStorage';
import * as reloj109 from '@/src/utils/syncedClock';
import { armarComoDelta } from '@/src/test-utils/armarComoDelta';
import { grupo, gasto, telefono, usar, foto, casilleros, type Telefono } from '@/src/test-utils/dosTelefonos';
import { acotarDeltaAlGrupo } from '@/src/sync/adaptadores/hushsplit/acotarDeltaAlGrupo';
import { applyDelta } from '@/src/sync/adaptadores/hushsplit/applyDelta';
import type { RecurringExpense } from '@/src/types/models';

const d = (m: number, day: number) => Date.UTC(2026, m - 1, day, 12);
const reloj = (at: number) => jest.setSystemTime(at);

const tpl = (over: Partial<RecurringExpense> = {}) => ({
  id: 'de_n1_abc', groupId: 'g-viejo', description: 'Alquiler', amount: 30000, currency: 'ARS',
  paidById: 'a', splitMode: 'equal', memberIds: ['a', 'b'],
  category: 'other', rule: { frequency: 'monthly', startDate: d(1, 10) },
  lastMaterializedAt: d(1, 10), isActive: true, createdAt: d(1, 10), createdById: 'a',
  updatedAt: d(1, 10), isDeleted: false, ...over,
}) as RecurringExpense;

/** B le debe 50000 a A y tienen un alquiler mensual del que B pone 15000. */
const con = (id: string): Telefono => ({ ...telefono(id), recurring: [tpl()] });

function hacer(t: Telefono, fn: () => void): Telefono {
  usar(t);
  fn();
  return foto();
}

/** Como el relay: sólo los grupos pedidos, con el filtro de recepción. */
function enviar(de: Telefono, a: Telefono, ids = de.groups.map(g => g.id)): Telefono {
  usar(de);
  const deltas = ids.map(id => [id, armarComoDelta(id, de.user!.id)] as const);
  usar(a);
  deltas.forEach(([id, delta]) => applyDelta(acotarDeltaAlGrupo(delta, id), a.user!.id));
  return foto();
}

const abrir = (t: Telefono) => hacer(t, () => applyDueRecurring(Date.now()));

function traspasar(t: Telefono) {
  let nuevo = '';
  const despues = hacer(t, () => {
    nuevo = traspasarGrupo(useGroupStore.getState().getById('g-viejo')!, 'Saldo', t.user!.id).id;
  });
  return { t: despues, nuevo };
}

/** A traspasa el 20; el 15 del mes siguiente B abre sin haberse enterado. */
function escenario() {
  const { t, nuevo } = traspasar(con('a'));
  reloj(d(2, 15));
  const b = abrir(con('b'));
  const a = abrir(t);
  return { a, b: abrir(enviar(a, b)), nuevo };
}

const saldos = (a: Telefono, b: Telefono) => [casilleros(a).leDeben, casilleros(b).debe];

beforeEach(() => {
  jest.useFakeTimers();
  reloj(d(1, 20));
  useGroupKeyStore.setState({ keys: [] });
  flushScopedWrites();
  createSecureStorage('groups').clearAll();
  createSecureStorage('recurring').clearAll();
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

it('sonda: la cuota de B no sale de su teléfono y aun así los dos ven lo mismo', () => {
  const { a, b } = escenario();
  expect(saldos(a, b)).toEqual([65000, 65000]);
});

it('si el grupo viejo de B llega a publicarse, tampoco suma dos veces, y borrar la nueva converge', () => {
  let { a, b, nuevo } = escenario();
  a = enviar(b, a, ['g-viejo']);
  expect(saldos(a, b)).toEqual([65000, 65000]);
  a = hacer(a, () => {
    const cuota = useExpenseStore.getState().expenses.find(e => e.groupId === nuevo && e.id.startsWith('rec_'))!;
    useExpenseStore.getState().updateExpense(cuota.id, { isDeleted: true });
  });
  b = enviar(a, b, [nuevo]);
  expect(saldos(a, b)).toEqual([50000, 50000]);
});

it('Métricas y «quién puso» cuentan la cuota una vez', () => {
  const { b, nuevo } = escenario();
  usar(b);
  const f = {
    expenses: b.expenses, groups: b.groups, archivedIds: b.archivedIds, personalEntries: [], me: 'b',
  };
  expect(metricasDelMes(f, '2026-02', 'ARS').loQueTeToco).toBe(15000);
  expect(gruposConGasto(f, '2026-02', 'ARS').map(g => [g.id, g.total])).toEqual([[nuevo, 30000]]);
});

it('una cuota que vence justo al traspasar cuenta una sola vez', () => {
  reloj(d(2, 10));
  const { t: a } = traspasar(con('a'));
  reloj(d(2, 15));
  const b = enviar(a, abrir(con('b')));
  expect(saldos(abrir(a), abrir(b))).toEqual([65000, 65000]);
});

it.each([
  ['adelantado', 3_600_000],
  ['atrasado', -3_600_000],
])('con el reloj del aparato %s respecto del de sync, cuenta una sola vez', (_n, desfase) => {
  // Entre los dos relojes cae el vencimiento.
  reloj(d(2, 10) + desfase / 2);
  jest.spyOn(reloj109, 'syncedNow').mockImplementation(() => Date.now() - desfase);
  let { t: a } = traspasar(abrir(con('a')));
  reloj(d(2, 15));
  a = abrir(a);
  const b = abrir(enviar(a, abrir(con('b'))));
  expect(saldos(a, b)).toEqual([65000, 65000]);
});

/** Como traspasó la 1.0.9: la plantilla conserva el id y pasa al grupo nuevo. */
function traspasado109(t: Telefono, yoTraspase: boolean): Telefono {
  const nuevo = grupo({ id: 'g-109', name: 'Viaje (2)', createdAt: d(1, 20), updatedAt: d(1, 20) });
  const arrastre = gasto({
    id: 'uuid-arrastre', groupId: 'g-109', amount: 50000, date: d(1, 20), createdAt: d(1, 20),
    splits: [{ userId: 'b', amount: 50000, isPaid: false }],
  });
  return {
    ...t,
    groups: [grupo({ supersededByGroupId: 'g-109' }), nuevo],
    expenses: [...t.expenses, arrastre],
    archivedIds: ['g-viejo'], reasons: { 'g-viejo': 'limit' },
    // La mudanza no llegaba a los demás: su copia sigue en el viejo.
    recurring: yoTraspase ? [tpl({ groupId: 'g-109' })] : [tpl()],
  };
}

it('traspaso hecho con 1.0.9: ninguna cuota se pierde ni se duplica', () => {
  const antesDeEnterarse = { ...con('b') };
  reloj(d(2, 15));
  const sinEnterarse = abrir(antesDeEnterarse);
  const a = abrir(traspasado109(con('a'), true));
  const base = traspasado109(sinEnterarse, false);
  const b = abrir(enviar(a, base));
  expect(saldos(a, b)).toEqual([65000, 65000]);
});

it('una cuota de un reloj adelantado que ya se había recibido no se vuelve a crear', () => {
  reloj(d(2, 10));
  const deB = abrir(con('b'));
  reloj(d(2, 10) - 3_600_000);
  // Sólo llega el gasto: la plantilla de A todavía no avanzó.
  let { t: a } = traspasar({ ...con('a'), expenses: deB.expenses });
  reloj(d(2, 15));
  a = abrir(a);
  const b = abrir(enviar(a, deB));
  expect(saldos(a, b)).toEqual([65000, 65000]);
});

it('una cuota sin plantilla heredera se cuenta como siempre, y un id ilegible también', () => {
  const { t } = traspasar(con('a'));
  const sueltas = ['rec_otra_' + d(2, 10), 'rec_sinfecha'].map(id => gasto({
    id, amount: 1000, date: d(2, 10), createdAt: d(2, 10),
    splits: [{ userId: 'b', amount: 1000, isPaid: false }],
  }));
  expect(casilleros({ ...t, expenses: [...t.expenses, ...sueltas] }).leDeben).toBe(52000);
});

/** Un sobre suelto por el topic de `topic`, como lo armaría un cliente modificado. */
const crudo = (t: Telefono, topic: string, tipo: 'recurring' | 'expenses', registro: unknown) => hacer(t, () =>
  applyDelta(acotarDeltaAlGrupo(envolver(tipo, [registro] as never, 'c'), topic), t.user!.id));

const enNuevo = (t: Telefono, nuevo: string) => t.recurring.filter(r => r.groupId === nuevo && !r.isDeleted);

it('B1: una heredera plantada en el grupo viejo no ocupa la de verdad', () => {
  const { t: a, nuevo } = traspasar(con('a'));
  let b = con('b');
  for (const id of [`de_n1_abc~${nuevo}`, `de_n1_abc~${'z'.repeat(36)}`]) {
    b = crudo(b, 'g-viejo', 'recurring', tpl({ id, amount: 999999 }));
    // Tampoco con el grupo nuevo declarado, si entra por el viejo.
    b = crudo(b, 'g-viejo', 'recurring', tpl({ id: `${id}x`, groupId: nuevo, amount: 999999 }));
  }
  b = enviar(a, b);
  expect(enNuevo(b, nuevo).map(r => r.amount)).toEqual([30000]);
});

it('B1: una falsa en el viejo no cuenta como heredera', () => {
  const groups = [
    grupo({ supersededByGroupId: 'g-nuevo' }), grupo({ id: 'g-nuevo', createdAt: d(1, 20) }),
  ];
  const cuota = gasto({ id: `rec_de_n1_abc_${d(2, 10)}` });
  useRecurringStore.setState({ recurring: [tpl({ id: 'de_n1_abc~g-nuevo' }), tpl({ id: 'de_n1_abc~otra' })] });
  expect(cuotaHeredada(cuota, groups)).toBe(false);
  useRecurringStore.setState({ recurring: [tpl({ id: 'de_n1_abc~otra', groupId: 'g-nuevo' })] });
  expect(cuotaHeredada(cuota, groups)).toBe(true);
});

it.each([
  ['borrada y absurda', 99999999999999, true],
  ['de la regla pero lejana', d(12, 10), false],
  ['de una fecha que la regla no da', d(1, 21), false],
])('B2: una cuota basura en el viejo (%s) no corre el alta ni anula la recurrente', (_n, at, isDeleted) => {
  const basura = gasto({ id: `rec_de_n1_abc_${at}`, amount: 1, date: at, createdAt: at, isDeleted });
  const inicial = con('a');
  let { t: a, nuevo } = traspasar({ ...inicial, expenses: [...inicial.expenses, basura] });
  expect(a.groups.find(g => g.id === nuevo)!.createdAt).toBe(d(1, 20));
  expect(enNuevo(a, nuevo)[0]!.lastMaterializedAt).toBe(d(1, 10));
  reloj(d(3, 15));
  a = abrir(a);
  expect(a.expenses.filter(e => e.groupId === nuevo && e.id.startsWith('rec_'))).toHaveLength(2);
});

it('O1: Personal cuenta la cuota una vez, también al congelar el grupo', () => {
  const { a, b } = escenario();
  const conLaDeB = enviar(b, a, ['g-viejo']);
  usar(conLaDeB);
  const f = { expenses: conLaDeB.expenses, payments: [], groups: conLaDeB.groups, me: 'a' };
  const deFebrero = (es: { date: number; amount: number }[]) =>
    es.filter(e => new Date(e.date).getUTCMonth() === 1).reduce((t, e) => t + e.amount, 0);
  expect(deFebrero(movimientosDerivados(f))).toBe(30000);
  expect(deFebrero(derivadosDelGrupo({ ...f, groupId: 'g-viejo' }))).toBe(0);
});

it('O6: la pantalla se recalcula cuando llega la heredera', () => {
  const { b, nuevo } = escenario();
  usar({ ...b, recurring: b.recurring.filter(r => r.groupId !== nuevo) });
  const r = renderHook(() => useGroupsTotalBalance('b'));
  const debe = () => r.result.current.reduce((n, x) => n + x.youOwe, 0);
  expect(debe()).toBe(80000);
  act(() => applyDelta(acotarDeltaAlGrupo(envolver('recurring', enNuevo(b, nuevo), 'a'), nuevo), 'b'));
  expect(debe()).toBe(65000);
});

describe('T-352: un corte en medio del guardado del traspaso', () => {
  /** El traspaso muere al volcar; del disco quedó sólo una parte. */
  function cortado(quedo: 'grupos' | 'recurrentes') {
    reloj(d(1, 20));
    const antes = con('a');
    usar(antes);
    const espia = jest.spyOn(userScope, 'flushScopedWrites').mockImplementationOnce(() => {
      throw new Error('corte');
    });
    expect(() => traspasarGrupo(useGroupStore.getState().getById('g-viejo')!, 'Saldo', 'a')).toThrow('corte');
    espia.mockRestore();
    if (quedo === 'grupos') useRecurringStore.setState({ recurring: antes.recurring });
    else useGroupStore.setState({ groups: antes.groups });
    completarTraspasoCortado();
    completarTraspasoCortado();
    return foto();
  }

  it('con el grupo nuevo guardado y las plantillas no, las pasa al nuevo, una vez', () => {
    let a = cortado('grupos');
    const nuevo = a.groups.find(g => g.id === 'g-viejo')!.supersededByGroupId!;
    expect(a.recurring.filter(r => !r.isDeleted).map(r => r.groupId)).toEqual([nuevo]);
    reloj(d(2, 15));
    a = abrir(a);
    expect(a.expenses.filter(e => e.id.startsWith('rec_')).map(e => e.groupId)).toEqual([nuevo]);
  });

  it('con las plantillas guardadas y el grupo nuevo no, vuelven al viejo', () => {
    let a = cortado('recurrentes');
    expect(a.recurring.filter(r => !r.isDeleted).map(r => r.id)).toEqual(['de_n1_abc']);
    reloj(d(2, 15));
    a = abrir(a);
    expect(a.expenses.filter(e => e.id.startsWith('rec_')).map(e => e.groupId)).toEqual(['g-viejo']);
  });

  it('un traspaso terminado no deja nada pendiente', () => {
    const { t } = traspasar(con('a'));
    const despues = hacer(t, completarTraspasoCortado);
    expect(despues.recurring).toBe(t.recurring);
  });
});


it('O1b: salir del grupo nuevo no vuelve a contar la cuota vieja, ni salir después del viejo', () => {
  const { a, b, nuevo } = escenario();
  usar(enviar(b, a, ['g-viejo']));
  const deFebrero = () => unirMovimientos(
    usePersonalStore.getState().entries,
    movimientosDerivados({
      expenses: useExpenseStore.getState().expenses, payments: [],
      groups: useGroupStore.getState().groups, me: 'a',
    }),
  ).filter(e => new Date(e.date).getUTCMonth() === 1).reduce((t, e) => t + e.amount, 0);
  expect(deFebrero()).toBe(30000);
  purgarGrupoLocalmente(nuevo);
  expect(deFebrero()).toBe(30000);
  purgarGrupoLocalmente('g-viejo');
  expect(deFebrero()).toBe(30000);
});

describe('O9: un corte al guardar repite la cuota en vez de perderla', () => {
  const guardadas = () => ['expenses', 'recurring'].map(nombre => {
    const s = createSecureStorage(nombre as 'expenses');
    return s.getAllKeys().map(k => s.getString(k)).join('');
  });

  it.each([
    ['al abrir', (t: Telefono) => abrir(t)],
    ['al traspasar', (t: Telefono) => traspasar(t).t],
  ])('%s: la cuota está en disco antes que la marca de generada', (_n, accion) => {
    createSecureStorage('expenses').clearAll();
    const antes = con('a');
    reloj(d(2, 15));
    const original = userScope.flushScopedWrites;
    const vistas: string[][] = [];
    jest.spyOn(userScope, 'flushScopedWrites').mockImplementation(() => { original(); vistas.push(guardadas()); });
    accion(antes);
    // En el primer volcado está la cuota, y la plantilla todavía no la da por generada.
    expect(vistas[0]![0]).toContain(`rec_de_n1_abc_${d(2, 10)}`);
    expect(vistas[0]![1]).not.toContain(`"lastMaterializedAt":${d(2, 10)}`);
  });
});

it('O7: una falsa con el mismo prefijo, antes en la lista, no deja sin heredera a la de verdad', () => {
  const inicial = con('a');
  const falsa = tpl({ id: 'de_n1_abc~falsa', amount: 999999, isActive: false });
  const { t: a, nuevo } = traspasar({ ...inicial, recurring: [falsa, ...inicial.recurring] });
  expect(enNuevo(a, nuevo).filter(r => r.isActive).map(r => r.amount)).toEqual([30000]);
});

describe('T-370: la cuota del viejo que llega después de salir del nuevo', () => {
  /** Lo que «Gastado» de A muestra en un mes (0 = enero). */
  const gastado = (t: Telefono, mes = 1) => {
    usar(t);
    return unirMovimientos(t.personal, movimientosDerivados({
      expenses: t.expenses, payments: [], groups: t.groups, me: 'a', guardados: t.personal,
    })).filter(e => new Date(e.date).getUTCMonth() === mes).reduce((n, e) => n + e.amount, 0);
  };
  const salir = (t: Telefono, ...ids: string[]) => hacer(t, () => ids.forEach(purgarGrupoLocalmente));
  const llega = (de: Telefono, a: Telefono) => enviar(de, a, ['g-viejo']);

  it('no se suma a la que ya quedó contada al salir, tampoco saliendo después del viejo', () => {
    const { a, b, nuevo } = escenario();
    const tarde = llega(b, salir(a, nuevo));
    expect(tarde.expenses.some(e => e.id === `rec_de_n1_abc_${d(2, 10)}`)).toBe(true);
    expect(gastado(tarde)).toBe(30000);
    expect(gastado(salir(tarde, 'g-viejo'))).toBe(30000);
  });

  it('ni volviendo a entrar al nuevo o al viejo', () => {
    const { a, b, nuevo } = escenario();
    const tarde = llega(b, salir(a, nuevo));
    expect(gastado(enviar(a, tarde, [nuevo]))).toBe(30000);
    const fuera = salir(tarde, 'g-viejo');
    expect(gastado(llega(b, { ...fuera, groups: a.groups.filter(g => g.id === 'g-viejo') }))).toBe(30000);
  });

  it('sin la del nuevo contada al salir, la del viejo cuenta', () => {
    reloj(d(1, 20));
    const { t, nuevo } = traspasar(con('a'));
    reloj(d(2, 15));
    const b = abrir(con('b'));
    // A sale sin haber llegado a crear la de febrero.
    expect(gastado(llega(b, salir(t, nuevo)))).toBe(30000);
  });

  it('una de otro mes, que el nuevo no llegó a tener, también cuenta', () => {
    const { a, nuevo } = escenario();
    const fuera = salir(a, nuevo);
    reloj(d(3, 15));
    // B nunca se enteró: trae la de febrero y la de marzo del viejo.
    const tarde = llega(abrir(con('b')), fuera);
    expect([gastado(tarde, 1), gastado(tarde, 2)]).toEqual([30000, 30000]);
  });

  it('con dos traspasos, la del primer grupo tampoco se suma a la del último', () => {
    const uno = traspasar(con('a'));
    let segundo = '';
    let a = hacer(uno.t, () => {
      segundo = traspasarGrupo(useGroupStore.getState().getById(uno.nuevo)!, 'Saldo', 'a').id;
    });
    reloj(d(2, 15));
    const b = abrir(con('b'));
    a = llega(b, salir(abrir(a), segundo));
    expect(gastado(a)).toBe(30000);
  });

  it('el respaldo que no trae la anulación tampoco la cuenta dos veces', () => {
    const { a, b, nuevo } = escenario();
    const fuera = salir(llega(b, a), nuevo);
    expect(gastado({ ...fuera, personal: fuera.personal.filter(e => !e.isDeleted) })).toBe(30000);
  });

  it('una plantilla movida por la 1.0.9, con su mismo id, no es heredera de sí misma', () => {
    const movida = tpl({ id: 'de_n1_abc~u', groupId: 'g-nuevo' });
    expect(tieneHeredera('de_n1_abc~u', 'g-nuevo', [movida])).toBe(false);
    expect(tieneHeredera('de_n1_abc', 'g-nuevo', [movida])).toBe(true);
  });
});

describe('T-370: la pantalla y las condiciones para no tapar de más', () => {
  const febrero = (es: { date: number; amount: number }[]) =>
    es.filter(e => new Date(e.date).getUTCMonth() === 1).reduce((n, e) => n + e.amount, 0);

  it('la pantalla de Personal cuenta la tardía una vez', () => {
    const { a, b, nuevo } = escenario();
    usar(enviar(b, hacer(a, () => purgarGrupoLocalmente(nuevo)), ['g-viejo']));
    const r = renderHook(() => useMovimientosPersonales());
    expect(febrero(r.result.current)).toBe(30000);
  });

  it('saliendo de los dos grupos nuevos, la del primero tampoco se cuenta dos veces', () => {
    const uno = traspasar(con('a'));
    let segundo = '';
    let a = hacer(uno.t, () => {
      segundo = traspasarGrupo(useGroupStore.getState().getById(uno.nuevo)!, 'Saldo', 'a').id;
    });
    reloj(d(2, 15));
    const b = abrir(con('b'));
    a = hacer(abrir(a), () => { purgarGrupoLocalmente(segundo); purgarGrupoLocalmente(uno.nuevo); });
    usar(enviar(b, a, ['g-viejo']));
    expect(febrero(renderHook(() => useMovimientosPersonales()).result.current)).toBe(30000);
  });

  const groups = [grupo({ supersededByGroupId: 'g-nuevo' })];
  const cuota = (plantilla: string) => gasto({ id: `rec_${plantilla}_${d(2, 10)}` });
  const congelada = (over: Record<string, unknown> = {}) => ({
    id: 'rep_x', kind: 'group_replicated' as const, description: 'Alquiler', amount: 30000, currency: 'ARS' as const,
    category: 'other' as const, date: d(2, 10), createdAt: d(2, 10), updatedAt: d(2, 10), isDeleted: false,
    sourceGroupId: 'g-nuevo', sourceGroupExpenseId: `rec_de_n1_abc~u_${d(2, 10)}`, ...over,
  });
  const tapada = (guardada: ReturnType<typeof congelada>, plantilla = 'de_n1_abc') =>
    yaContadaPorHeredera([guardada], groups)(cuota(plantilla));

  it('la congelada de la heredera tapa la del viejo', () => {
    expect(tapada(congelada())).toBe(true);
  });

  it.each([
    ['la congelada no es de una heredera (sin `~`)', { sourceGroupExpenseId: `rec_de_n1_abc_${d(2, 10)}` }, 'de_n1_abc~w'],
    ['es la misma plantilla, no otra', {}, 'de_n1_abc~u'],
    ['es de un grupo que no sucede al viejo', { sourceGroupId: 'g-ajeno' }, 'de_n1_abc'],
    ['la congelada está borrada', { isDeleted: true }, 'de_n1_abc'],
    ['es de otro origen', {}, 'de_n1_otra'],
    ['es de otro vencimiento', { sourceGroupExpenseId: `rec_de_n1_abc~u_${d(3, 10)}` }, 'de_n1_abc'],
  ])('cuenta la del viejo si %s', (_n, over, plantilla) => {
    expect(tapada(congelada(over), plantilla)).toBe(false);
  });
});

