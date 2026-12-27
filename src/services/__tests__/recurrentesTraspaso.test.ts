/**
 * T-331: al traspasar, quien traspasa crea plantillas nuevas en el grupo nuevo
 * y cancela las viejas. Los demás las reciben como cualquier registro.
 */
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), announceGroupToContacts: jest.fn(), startRelay: jest.fn(),
  deviceId: () => 'dev', reiniciarSyncPorCambioDeCuenta: jest.fn(), anunciarMiTarjeta: jest.fn(),
}));

import { applyDueRecurring } from '@/src/store/session';
import { cancelarRecurrente, pausarRecurrente, reanudarRecurrente } from '@/src/services/recurrentes';
import { traspasarGrupo } from '@/src/services/groupTraspaso';
import { deudasDelGrupo } from '@/src/algorithms/deudasDelGrupo';
import { netaEnElGasto } from '@/src/algorithms/marcaDeReparto';
import { useArchiveStore } from '@/src/store/archiveStore';
import { mergeByIdLevels } from '@/src/store/mergeLevels';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import * as userScope from '@/src/store/userScope';
import { flushScopedWrites } from '@/src/store/userScope';
import { schedulePublish } from '@/src/sync/motor/relayEngine';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { armarComoDelta } from '@/src/test-utils/armarComoDelta';
import { grupo, foto, usar, telefono, type Telefono } from '@/src/test-utils/dosTelefonos';
import { envolver } from '@/src/sync/adaptadores/hushsplit/adaptadorHushSplit';
import { acotarDeltaAlGrupo } from '@/src/sync/adaptadores/hushsplit/acotarDeltaAlGrupo';
import { applyDelta } from '@/src/sync/adaptadores/hushsplit/applyDelta';
import type { RecurringExpense } from '@/src/types/models';

const d = (m: number, day: number) => Date.UTC(2026, m - 1, day, 12);
const reloj = (at: number) => jest.setSystemTime(at);

const tpl = (over: Partial<RecurringExpense> = {}) => ({
  id: 'r1', groupId: 'g-viejo', description: 'Alquiler', amount: 30000, currency: 'ARS',
  paidById: 'a', splitMode: 'percentage', splitValues: { a: 70, b: 30 }, memberIds: ['a', 'b'],
  category: 'other', rule: { frequency: 'monthly', startDate: d(1, 10) },
  lastMaterializedAt: d(1, 10), isActive: true, k: 'clave', s: 'firma', rev: 1,
  createdAt: d(1, 10), createdById: 'a', updatedAt: d(1, 10), isDeleted: false,
  ...over,
}) as RecurringExpense;

/** Teléfono de `id`, miembro de un grupo de tres, con la plantilla. */
const con = (id: string, over: Partial<RecurringExpense> = {}): Telefono => ({
  ...telefono(id),
  groups: [grupo({ memberIds: ['a', 'b', 'c'], miembros: {
    a: { estado: 'in', at: 1 }, b: { estado: 'in', at: 1 }, c: { estado: 'in', at: 1 },
  } })],
  recurring: [tpl(over)],
});

function hacer(t: Telefono, fn: () => void): Telefono {
  usar(t);
  fn();
  return foto();
}

function traspasar(t: Telefono) {
  let nuevo = '';
  const despues = hacer(t, () => {
    nuevo = traspasarGrupo(useGroupStore.getState().getById('g-viejo')!, 'Saldo', t.user!.id).id;
  });
  return { t: despues, nuevo };
}

/** Como el relay: cada grupo por su topic, con el filtro de recepción. */
function enviar(de: Telefono, a: Telefono): Telefono {
  usar(de);
  const deltas = de.groups.map(g => [g.id, armarComoDelta(g.id, de.user!.id)] as const);
  usar(a);
  deltas.forEach(([id, delta]) => applyDelta(acotarDeltaAlGrupo(delta, id), a.user!.id));
  return foto();
}

/** Un sobre suelto por el topic de `topic`, como lo armaría un cliente modificado. */
const crudo = (a: Telefono, topic: string, r: RecurringExpense) => hacer(a, () =>
  applyDelta(acotarDeltaAlGrupo(envolver('recurring', [r], 'c'), topic), a.user!.id));

const abrir = (t: Telefono) => hacer(t, () => applyDueRecurring(Date.now()));
const vivas = (t: Telefono) => t.recurring.filter(r => !r.isDeleted);
const nueva = (t: Telefono) => vivas(t)[0]!;
const cuotas = (t: Telefono) => t.expenses.filter(e => e.id.startsWith('rec_') && !e.isDeleted);
const enGrupo = (t: Telefono) => cuotas(t).map(e => [e.id, e.groupId]);

/** Los tres ya enterados del traspaso. */
function tres(over: Partial<RecurringExpense> = {}) {
  const { t: a, nuevo } = traspasar(con('a', over));
  return { a, b: enviar(a, con('b', over)), c: enviar(a, con('c', over)), nuevo };
}

beforeEach(() => {
  jest.useFakeTimers();
  reloj(d(1, 20));
  useGroupKeyStore.setState({ keys: [] });
  flushScopedWrites();
  createSecureStorage('groups').clearAll();
  createSecureStorage('recurring').clearAll();
});
afterEach(() => jest.useRealTimers());

it('en los tres queda cancelada la vieja y una sola nueva, igual salvo el id y el autor', () => {
  const { a, b, c, nuevo } = tres({ createdById: 'b', isActive: false });
  for (const t of [a, b, c]) {
    expect(t.recurring.find(r => r.id === 'r1')).toMatchObject({ groupId: 'g-viejo', isDeleted: true });
    expect(vivas(t)).toHaveLength(1);
    expect(nueva(t)).toMatchObject({
      groupId: nuevo, createdById: 'a', isActive: false, lastMaterializedAt: d(1, 10),
      rule: tpl().rule, paidById: 'a', splitValues: { a: 70, b: 30 }, memberIds: ['a', 'b'],
    });
    expect(nueva(t).id).not.toBe('r1');
    // La firma vieja no se arrastra: la nueva nace como un alta mía.
    expect(nueva(t).k).not.toBe('clave');
  }
});

it('cada cuota se crea una sola vez y en el grupo nuevo, aunque abran los tres', () => {
  let { a, b, c, nuevo } = tres();
  reloj(d(2, 15));
  a = abrir(a); b = abrir(b); c = abrir(c);
  a = enviar(c, enviar(b, a));
  b = enviar(a, b);
  for (const t of [a, b]) {
    expect(enGrupo(t)).toEqual([[`rec_${nueva(t).id}_${d(2, 10)}`, nuevo]]);
  }
});

it('la vencida antes de traspasar queda en el viejo; la del mismo día más tarde, en el nuevo', () => {
  reloj(d(2, 10) - 3_600_000);
  let { t: a, nuevo } = traspasar(con('a'));
  expect(cuotas(a)).toHaveLength(0);
  reloj(d(2, 10) + 1);
  a = abrir(abrir(a));
  expect(enGrupo(a)).toEqual([[`rec_${nueva(a).id}_${d(2, 10)}`, nuevo]]);

  reloj(d(3, 15));
  const otro = traspasar(con('a')).t;
  expect(enGrupo(otro)).toEqual([
    [`rec_r1_${d(2, 10)}`, 'g-viejo'], [`rec_r1_${d(3, 10)}`, 'g-viejo'],
  ]);
  expect(cuotas(abrir(otro))).toHaveLength(2);
});

it('cancelar desde el grupo nuevo, quien sea, frena a todos', () => {
  let { a, b, c } = tres();
  b = hacer(b, () => cancelarRecurrente(nueva(b).id));
  a = enviar(b, a);
  c = enviar(b, c);
  reloj(d(3, 15));
  for (const t of [a, b, c]) {
    expect(vivas(t)).toHaveLength(0);
    expect(cuotas(abrir(t))).toHaveLength(0);
  }
});

it('quien traspasó pausa y reanuda desde el nuevo, y conserva el día 31', () => {
  const over = { createdById: 'b', rule: { frequency: 'monthly' as const, startDate: d(1, 31) }, lastMaterializedAt: d(1, 31) };
  reloj(d(2, 1));
  let { a, b } = tres(over);
  a = hacer(a, () => { pausarRecurrente(nueva(a).id); });
  b = enviar(a, b);
  expect(nueva(b).isActive).toBe(false);
  reloj(d(3, 1));
  a = hacer(a, () => { reanudarRecurrente(nueva(a).id); });
  reloj(d(4, 1));
  a = abrir(a);
  expect(cuotas(a).map(e => e.id.slice(-13))).toEqual([`${d(3, 31)}`]);
});

it('si la baja llega antes que la plantilla nueva, se ponen al día al recibirla', () => {
  let { t: a, nuevo } = traspasar(con('a'));
  usar(a);
  const porViejo = armarComoDelta('g-viejo', 'a');
  let b = hacer(con('b'), () => applyDelta(acotarDeltaAlGrupo(porViejo, 'g-viejo'), 'b'));
  reloj(d(3, 15));
  b = abrir(b);
  expect(cuotas(b)).toHaveLength(0);
  b = abrir(enviar(a, b));
  expect(cuotas(b).map(e => e.groupId)).toEqual([nuevo, nuevo]);
});

it('B1: una plantilla inventada en el viejo no llega al nuevo', () => {
  let { a, nuevo } = tres();
  a = crudo(a, 'g-viejo', tpl({ id: 'inventada', amount: 999999 }));
  reloj(d(3, 15));
  a = abrir(a);
  expect(a.recurring.find(r => r.id === 'inventada')!.groupId).toBe('g-viejo');
  expect(a.expenses.filter(e => e.amount === 999999)).toHaveLength(0);
  expect(cuotas(a).every(e => e.groupId === nuevo)).toBe(true);
});

it('B2: una plantilla que llega tarde al viejo se queda ahí y se puede cancelar; la del nuevo también', () => {
  let { a, b } = tres();
  const tarde = tpl({ id: 'gym', createdById: 'b' });
  b = hacer(b, () => useRecurringStore.setState({ recurring: [...useRecurringStore.getState().recurring, tarde] }));
  a = enviar(b, a);
  a = hacer(a, () => { cancelarRecurrente('gym'); cancelarRecurrente(nueva(a).id); });
  b = enviar(a, b);
  expect(vivas(a)).toHaveLength(0);
  expect(vivas(b)).toHaveLength(0);
});

/** Como una 1.0.9: no archiva el viejo y mergea sin la conciliación de T-312. */
function recibir109(de: Telefono, a: Telefono): Telefono {
  usar(de);
  const deltas = de.groups.map(g => [g.id, armarComoDelta(g.id, de.user!.id)] as const);
  let recurring = a.recurring;
  for (const [id, delta] of deltas) {
    const entran = (delta.recurring ?? []).filter(r => r.groupId === id
      && (recurring.find(x => x.id === r.id)?.groupId ?? id) === id);
    recurring = mergeByIdLevels('recurring', recurring, entran, Date.now());
  }
  usar(de);
  const nuevos = de.groups.filter(g => !a.groups.some(x => x.id === g.id));
  return { ...a, recurring, groups: [...a.groups, ...nuevos] };
}

it('un teléfono 1.0.9 deja de generar en el viejo y genera la misma cuota en el nuevo', () => {
  let { t: a, nuevo } = traspasar(con('a'));
  const c = recibir109(a, con('c'));
  reloj(d(2, 15));
  a = abrir(a);
  expect(enGrupo(abrir(c))).toEqual(enGrupo(a));
  expect(cuotas(a).map(e => e.groupId)).toEqual([nuevo]);
});

it('repetir el traspaso no deja dos plantillas, y lo guardado trae la baja y la nueva juntas', () => {
  const { t } = traspasar(con('a'));
  // El mismo grupo no se traspasa dos veces (T-362).
  const dos = hacer(t, () => {
    expect(() => traspasarGrupo(useGroupStore.getState().getById('g-viejo')!, 'Saldo', 'a')).toThrow();
  });
  expect(vivas(dos)).toHaveLength(1);
  usar(dos);
  const guardado = JSON.parse(createSecureStorage('recurring').getAllKeys()
    .map(k => createSecureStorage('recurring').getString(k))[0]!) as RecurringExpense[];
  expect(guardado.filter(r => !r.isDeleted)).toHaveLength(1);
  expect(guardado.find(r => r.id === 'r1')!.isDeleted).toBe(true);
});

describe('las cuotas trasladadas conservan la regla de reparto (T-322)', () => {
  const multi = {
    amount: 100000, splitMode: 'equal' as const, splitValues: undefined,
    payers: [{ userId: 'a', amount: 70000 }, { userId: 'b', amount: 30000 }],
  };
  const paresDe = (t: Telefono) => {
    const ultima = cuotas(t).sort((x, y) => x.date - y.date).at(-1)!;
    return deudasDelGrupo([ultima], [], ['a', 'b', 'c'])
      .map(p => [p.deudor, p.acreedor, p.monto]).sort();
  };
  const otraVez = (t: Telefono, desde: string) => hacer(t, () => {
    traspasarGrupo(useGroupStore.getState().getById(desde)!, 'Saldo', 'a');
  });

  it.each([
    ['con marca', 'de_n1_abc', [['b', 'a', 20000]]],
    ['sin marca', 'de_abc', [['a', 'b', 15000], ['b', 'a', 35000]]],
  ])('%s: mismas deudas por par sin traspaso, con uno y con dos', (_n, id, pares) => {
    reloj(d(2, 15));
    expect(paresDe(abrir(con('a', { ...multi, id })))).toEqual(pares);

    reloj(d(1, 20));
    let { t: a, nuevo } = traspasar(con('a', { ...multi, id }));
    reloj(d(2, 15));
    a = abrir(a);
    expect(paresDe(a)).toEqual(pares);

    a = otraVez(a, nuevo);
    reloj(d(3, 15));
    a = abrir(a);
    expect(paresDe(a)).toEqual(pares);
    expect(netaEnElGasto(`rec_${nueva(a).id}_0`)).toBe(id === 'de_n1_abc');
  });
});

it('cuando V queda archivado, lo del grupo nuevo ya está guardado', () => {
  const original = useArchiveStore.getState().setArchived;
  let alArchivar: { grupos: string; recurrentes: string } | undefined;
  const leer = (nombre: 'groups' | 'recurring') => createSecureStorage(nombre).getAllKeys()
    .map(k => createSecureStorage(nombre).getString(k)).join('');
  useArchiveStore.setState({
    setArchived: (...args: Parameters<typeof original>) => {
      alArchivar = { grupos: leer('groups'), recurrentes: leer('recurring') };
      original(...args);
    },
  });
  try {
    const { nuevo } = traspasar(con('a'));
    expect(alArchivar!.grupos).toContain(`"supersededByGroupId":"${nuevo}"`);
    expect(alArchivar!.recurrentes).toContain(`"groupId":"${nuevo}"`);
  } finally {
    useArchiveStore.setState({ setArchived: original });
  }
});

it('V queda marcado para publicar antes de volcar, y lo que sale lleva la marca y las bajas', () => {
  const publicar = jest.mocked(schedulePublish);
  let salio: ReturnType<typeof armarComoDelta> | undefined;
  // Como el motor: la publicación arma el estado cuando vence la espera.
  publicar.mockImplementation(id => {
    if (id === 'g-viejo') setTimeout(() => { salio = armarComoDelta(id, 'a'); }, 1500);
  });
  const original = userScope.flushScopedWrites;
  let alVolcar: string[] | undefined;
  const espia = jest.spyOn(userScope, 'flushScopedWrites').mockImplementation(() => {
    alVolcar ??= publicar.mock.calls.map(c => c[0]);
    original();
  });
  publicar.mockClear();
  try {
    const { nuevo } = traspasar(con('a'));
    expect(alVolcar).toContain('g-viejo');
    expect(salio).toBeUndefined();
    jest.advanceTimersByTime(1500);
    expect(salio!.groups![0]!.supersededByGroupId).toBe(nuevo);
    expect(salio!.recurring!.find(r => r.id === 'r1')!.isDeleted).toBe(true);
  } finally {
    espia.mockRestore();
    publicar.mockReset();
  }
});
