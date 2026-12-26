/**
 * T-311 ronda 2: el traspaso nunca hace desaparecer deuda ni la cuenta dos
 * veces, sepa lo que sepa cada teléfono.
 */
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), announceGroupToContacts: jest.fn(), startRelay: jest.fn(),
  deviceId: () => 'dev', reiniciarSyncPorCambioDeCuenta: jest.fn(), anunciarMiTarjeta: jest.fn(),
}));

// Registra el archivado que corre al final de `applyDelta`.
import '@/src/store/session';
import { pagosParaSaldarConAmigo } from '@/src/algorithms/saldoSinCompensar';
import { calculateBalancesByCurrency } from '@/src/algorithms/calculateBalances';
import { libroDeDeudas, saldoPendiente, estaTraspasado } from '@/src/algorithms/libroDeDeudas';
import { traspasarGrupo } from '@/src/services/groupTraspaso';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import {
  grupo, gasto, aMedias, pago, foto, usar, telefono, con, enviar, sincronizar, casilleros,
  type Telefono,
} from '@/src/test-utils/dosTelefonos';

function traspasar(t: Telefono, viejoId = 'g-viejo'): { t: Telefono; nuevo: string } {
  usar(t);
  const nuevo = traspasarGrupo(useGroupStore.getState().getById(viejoId)!, 'Saldo anterior', t.user!.id);
  return { t: foto(), nuevo: nuevo.id };
}

/** Los dos teléfonos, ya traspasado y todo recibido. */
function traspasados() {
  const { t, nuevo } = traspasar(telefono('a'));
  const [a, b] = sincronizar(t, telefono('b'));
  return { a, b, nuevo };
}

const libroDe = (t: Telefono, id: string) =>
  libroDeDeudas(t.groups.find(g => g.id === id), t);

beforeEach(() => useGroupKeyStore.setState({ keys: [] }));

it('QA 1 · B carga «Hotel 4.000» en el viejo sin haber visto el traspaso', () => {
  const { t: a } = traspasar(telefono('a'));
  const b = con(telefono('b'), { expenses: [aMedias('hotel', 'g-viejo', 400000, 'b')] });
  expect(casilleros(b)).toEqual({ debe: 50000, leDeben: 200000 });

  const [a2, b2] = sincronizar(a, b);
  expect(casilleros(a2)).toEqual({ debe: 200000, leDeben: 50000 });
  expect(casilleros(b2)).toEqual({ debe: 50000, leDeben: 200000 });
});

it('QA 2 · el «Taxi 600» de B no había llegado cuando A traspasó', () => {
  const b = con(telefono('b'), { expenses: [aMedias('taxi', 'g-viejo', 60000, 'b')] });
  const { t: a, nuevo } = traspasar(telefono('a'));
  const bSoloConElTraspaso = enviar(a, b);
  expect(casilleros(bSoloConElTraspaso)).toEqual({ debe: 50000, leDeben: 30000 });

  const [a2, b2] = sincronizar(a, b);
  expect(casilleros(a2)).toEqual({ debe: 30000, leDeben: 50000 });
  expect(casilleros(b2)).toEqual({ debe: 50000, leDeben: 30000 });
  expect(a2.expenses.filter(e => e.groupId === nuevo)).toHaveLength(1);
});

it('un pago que llega tarde al viejo: nadie debe ni le deben', () => {
  const b = con(telefono('b'), { payments: [pago('p', 'g-viejo', 'b', 'a', 50000)] });
  const { t: a } = traspasar(telefono('a'));
  const [a2, b2] = sincronizar(a, b);
  expect(casilleros(a2)).toEqual({ debe: 0, leDeben: 0 });
  expect(casilleros(b2)).toEqual({ debe: 0, leDeben: 0 });
});

it('el grupo nuevo llega antes que su gasto de traspaso y viceversa', () => {
  const { t: a, nuevo } = traspasar(telefono('a'));
  const sinCarry = { ...a, expenses: a.expenses.filter(e => e.groupId !== nuevo) };
  let b = enviar(sinCarry, telefono('b'));
  expect(casilleros(b)).toEqual({ debe: 50000, leDeben: 0 });
  b = enviar(a, b);
  expect(casilleros(b)).toEqual({ debe: 50000, leDeben: 0 });
});

it('saldar desde Amigos cubre el saldo pendiente y deja todo en cero', () => {
  const { t } = traspasar(telefono('a'));
  const [a, b] = sincronizar(t, con(telefono('b'), { expenses: [aMedias('taxi', 'g-viejo', 60000, 'a')] }));
  usar(b);
  const pagos = pagosParaSaldarConAmigo({ ...b, yo: 'b', amigo: 'a' });
  expect(pagos).toHaveLength(1);
  expect(pagos[0]!.amount).toBe(80000);

  const b2 = con(b, { payments: [pago('p', pagos[0]!.groupId, 'b', 'a', pagos[0]!.amount)] });
  const [a3, b3] = sincronizar(a, b2);
  expect(casilleros(a3)).toEqual({ debe: 0, leDeben: 0 });
  expect(casilleros(b3)).toEqual({ debe: 0, leDeben: 0 });
});

it('el saldo pendiente no es un registro: no se guarda y se muestra con el grupo anterior', () => {
  const { a, nuevo } = traspasados();
  expect(saldoPendiente(a.groups.find(g => g.id === nuevo)!, a)).toBeNull();

  const conTarde = con(a, { expenses: [aMedias('hotel', 'g-viejo', 400000, 'b')] });
  const pendiente = saldoPendiente(conTarde.groups.find(g => g.id === nuevo)!, conTarde)!;
  expect(pendiente.grupoAnterior.id).toBe('g-viejo');
  expect(pendiente.deudas).toEqual([{ deudor: 'a', acreedor: 'b', currency: 'ARS', monto: 200000 }]);
  expect(conTarde.expenses.some(e => e.id.startsWith('res_'))).toBe(false);
});

it('cadena V → S → S2: lo cargado tarde en V llega a S2', () => {
  const primero = traspasar(telefono('a'));
  const segundo = traspasar(primero.t, primero.nuevo);
  const [a, b] = sincronizar(
    segundo.t, con(telefono('b'), { expenses: [aMedias('hotel', 'g-viejo', 400000, 'b')] }),
  );
  expect(casilleros(a)).toEqual({ debe: 200000, leDeben: 50000 });
  expect(casilleros(b)).toEqual({ debe: 50000, leDeben: 200000 });
  expect(libroDe(b, 'g-viejo').expenses).toEqual([]);
  expect(libroDe(b, primero.nuevo).expenses).toEqual([]);

  // Traspasar S2 arrastra también lo que llegó tarde a V.
  const tercero = traspasar(b, segundo.nuevo);
  // El traspaso traslada el neto: 2.000 − 500.
  expect(casilleros(tercero.t)).toEqual({ debe: 0, leDeben: 150000 });
});

it('borrar a propósito el gasto de traspaso no lo resucita como pendiente', () => {
  const { a, nuevo } = traspasados();
  const borrado = {
    ...a, expenses: a.expenses.map(e => (e.groupId === nuevo ? { ...e, isDeleted: true } : e)),
  };
  expect(casilleros(borrado)).toEqual({ debe: 0, leDeben: 0 });
});

it('editarle el monto al gasto de traspaso no cambia la deuda', () => {
  const { a, nuevo } = traspasados();
  const editado = {
    ...a,
    expenses: a.expenses.map(e => (e.groupId !== nuevo ? e : {
      ...e, amount: 10000, payers: [{ userId: 'a', amount: 10000 }],
      splits: [{ userId: 'b', amount: 10000, isPaid: false }],
    })),
  };
  expect(casilleros(editado)).toEqual({ debe: 0, leDeben: 50000 });
});

it('sin ningún registro del viejo vale lo trasladado', () => {
  const { a, nuevo } = traspasados();
  const sinViejo = { ...a, expenses: a.expenses.filter(e => e.groupId === nuevo) };
  expect(casilleros(sinViejo)).toEqual({ debe: 0, leDeben: 50000 });
});

it('alguien fuera del roster del grupo nuevo: la deuda entre los demás queda igual', () => {
  const { a, nuevo } = traspasados();
  const tres = gasto({
    id: 'tres', amount: 90000, paidById: 'a',
    splits: ['a', 'b', 'c'].map(userId => ({ userId, amount: 30000, isPaid: false })),
  });
  const viejo = a.groups.find(g => g.id === 'g-viejo')!;
  const t = con({
    ...a, groups: [{ ...viejo, memberIds: ['a', 'b', 'c'] }, ...a.groups.filter(g => g.id !== 'g-viejo')],
  }, { expenses: [tres] });
  expect(t.groups.find(g => g.id === nuevo)!.memberIds).toEqual(['a', 'b']);
  expect(casilleros(t)).toEqual({ debe: 0, leDeben: 80000 });
});

it('una marca en círculo no vacía los dos grupos', () => {
  const uno = grupo({ id: 'x', supersededByGroupId: 'y' });
  const dos = grupo({ id: 'y', supersededByGroupId: 'x' });
  expect(estaTraspasado(uno, [uno, dos])).toBe(false);
});

/**
 * Propiedad: gastos y pagos antes y después del traspaso, en cualquiera de los
 * dos teléfonos, con envíos parciales en cualquier orden. Cuando los dos
 * recibieron todo, ven las mismas deudas y el neto es el de no haber traspasado.
 */
describe('propiedad: el traspaso no crea ni pierde deuda', () => {
  const semillas = Array.from({ length: 150 }, (_, i) => i + 1);

  function azar(semilla: number) {
    let s = semilla;
    return (n: number) => {
      s = (s * 48271) % 2147483647;
      return s % n;
    };
  }

  it.each(semillas)('semilla %i', semilla => {
    const n = azar(semilla * 7919);
    let t = { a: telefono('a'), b: telefono('b') };
    let nuevo = '';
    let id = 0;
    const pasoTraspaso = n(8);

    for (let paso = 0; paso < 12; paso++) {
      if (paso === pasoTraspaso) {
        const r = traspasar(t.a);
        t = { ...t, a: r.t };
        nuevo = r.nuevo;
      }
      const quien = n(2) === 0 ? 'a' : 'b';
      const otro = quien === 'a' ? 'b' : 'a';
      const yo = t[quien];
      // Quien ya archivó el viejo carga en el nuevo.
      const groupId = yo.archivedIds.includes('g-viejo') ? nuevo : 'g-viejo';
      const accion = n(4);
      if (accion === 0) {
        t = { ...t, [quien]: con(yo, { expenses: [aMedias(`x${++id}`, groupId, (n(500) + 1) * 200, quien)] }) };
      } else if (accion === 1) {
        t = { ...t, [quien]: con(yo, { payments: [pago(`p${++id}`, groupId, quien, otro, (n(300) + 1) * 100)] }) };
      } else {
        const ids = [['g-viejo'], [nuevo], undefined][n(3)];
        t = { ...t, [otro]: enviar(yo, t[otro], ids) };
      }
    }

    const [a, b] = sincronizar(...sincronizar(t.a, t.b));
    // Lo que habría sin traspaso: todo lo cargado, sin el gasto trasladado.
    const cargados = a.expenses.filter(e => !e.id.startsWith('tra_'));
    const neto = calculateBalancesByCurrency(cargados, a.payments, ['a', 'b'])
      .find(u => u.userId === 'a')?.balances[0]?.amount ?? 0;

    const deA = casilleros(a);
    const deB = casilleros(b);
    expect(deA.leDeben - deA.debe).toBe(neto);
    expect(deB).toEqual({ debe: deA.leDeben, leDeben: deA.debe });
  });
});
