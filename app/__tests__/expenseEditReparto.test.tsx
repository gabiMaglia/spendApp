import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { router } from 'expo-router';
import NewExpenseScreen from '@/app/expense/new';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useUserStore } from '@/src/store/userStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useSettingsStore } from '@/src/store/settingsStore';
import { useCommentStore } from '@/src/store/commentStore';
import { deudasDelGrupo } from '@/src/algorithms/deudasDelGrupo';
import type { Expense, Group, User } from '@/src/types/models';

/** T-310 (PLA-1): al editar un gasto, lo que el usuario no tocó no cambia. */

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn() },
  useLocalSearchParams: () => ({ expenseId: 'e1' }),
}));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  announceGroupToContacts: jest.fn(), schedulePublish: jest.fn(), deviceId: () => 'dev-1',
}));

const grupo = (ids: string[]): Group => ({
  id: 'g1', name: 'Viaje', memberIds: ids, currency: 'ARS',
  miembros: {}, createdAt: 0, createdById: 'ua', updatedAt: 0, isDeleted: false,
});

const partes = (...p: [string, number][]) => p.map(([userId, amount]) => ({ userId, amount, isPaid: userId === 'ua' }));

const gasto = (o: Partial<Expense> = {}): Expense => ({
  id: 'e1', groupId: 'g1', description: 'Cena', amount: 100000, currency: 'ARS', paidById: 'ua',
  splitMode: 'equal', splits: partes(['ua', 50000], ['ub', 50000]),
  category: 'food', date: Date.UTC(2026, 0, 10), createdAt: 0, createdById: 'ua', updatedAt: 1, isDeleted: false, ...o,
});

function abrir(e: Expense, miembros: string[], skin: 'aero' | 'default') {
  useSettingsStore.setState({ skin });
  useAuthStore.setState({ currentUser: { id: 'ua', name: 'Ana' } as User, isPro: false });
  useGroupStore.setState({ groups: [grupo(miembros)] });
  useExpenseStore.setState({ expenses: [e] });
  useUserStore.setState({ users: ['ua', 'ub', 'uc'].map(id => ({ id, name: `nombre-${id}` }) as User) });
  useGroupKeyStore.setState({ keys: [] });
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const r = render(<NewExpenseScreen />);
  const aero = skin === 'aero';
  return {
    r,
    describir: () => fireEvent.changeText(r.getByDisplayValue('Cena'), 'Cena con postre'),
    monto: (v: string) => fireEvent.changeText(r.getByDisplayValue(/^1\.?000(,00)?$/), v),
    abrirReparto: () => { if (aero) fireEvent.press(r.getByTestId('frase-reparto')); },
    abrirPagadores: () => { if (aero) fireEvent.press(r.getByTestId('frase-pagador')); },
    guardar: () => {
      fireEvent.press(r.getByTestId('expense-save-btn'));
      return useExpenseStore.getState().expenses[0]!;
    },
  };
}

const nucleo = (e: Expense) => ({
  paidById: e.paidById, payers: e.payers, splitMode: e.splitMode, splits: e.splits,
});
const montos = (e: Expense) => Object.fromEntries(e.splits.map(s => [s.userId, s.amount]));

const MULTI = { payers: [{ userId: 'ua', amount: 60000 }, { userId: 'ub', amount: 40000 }] };
const TERCIOS = partes(['ua', 33334], ['ub', 33333], ['uc', 33333]);

const FILAS: [string, Partial<Expense>, string[]][] = [
  ['varios pagadores', MULTI, ['ua', 'ub']],
  ['traspaso (custom)', { splitMode: 'custom', splits: partes(['ub', 100000]) }, ['ua', 'ub', 'uc']],
  ['entró alguien después', {}, ['ua', 'ub', 'uc']],
  ['salió alguien', { splits: TERCIOS }, ['ua', 'ub']],
  ['pagador que ya no está', { paidById: 'uc' }, ['ua', 'ub']],
  ['modo equal con el centavo impar al revés', { amount: 100001, splits: partes(['ua', 50000], ['ub', 50001]) }, ['ua', 'ub']],
  ['modo percentage', { splitMode: 'percentage', amount: 10189, splits: partes(['ub', 5095], ['ua', 5094]) }, ['ua', 'ub', 'uc']],
  ['modo custom', { splitMode: 'custom', splits: partes(['ua', 70000], ['ub', 30000]) }, ['ua', 'ub']],
  ['modo shares', { splitMode: 'shares', splits: partes(['ua', 75000], ['ub', 25000]) }, ['ua', 'ub', 'uc']],
];

describe.each(['aero', 'default'] as const)('editar un gasto (skin %s)', skin => {
  it.each(FILAS)('sólo la descripción: %s', (_n, over, miembros) => {
    const e = gasto(over);
    const p = abrir(e, miembros, skin);
    p.describir();
    const s = p.guardar();
    expect(s.description).toBe('Cena con postre');
    expect(nucleo(s)).toStrictEqual({ ...nucleo(e), payers: e.payers });
  });

  describe('varios pagadores', () => {
    it('se ven precargados con sus montos', () => {
      const p = abrir(gasto(MULTI), ['ua', 'ub'], skin);
      p.abrirPagadores();
      expect(p.r.getByDisplayValue('600')).toBeTruthy();
      expect(p.r.getByDisplayValue('400')).toBeTruthy();
    });

    it('si cambia el total no guarda, y la pantalla lo muestra', () => {
      const p = abrir(gasto(MULTI), ['ua', 'ub'], skin);
      p.monto('1200');
      expect(p.r.getAllByText(/^payers\.missing/).length).toBeGreaterThan(0);
      expect(nucleo(p.guardar())).toStrictEqual(nucleo(gasto(MULTI)));
    });

    it('volver a un pagador es explícito y ahí sí se guarda uno solo', () => {
      const p = abrir(gasto(MULTI), ['ua', 'ub'], skin);
      p.abrirPagadores();
      fireEvent.press(p.r.getByText('payers.single'));
      const s = p.guardar();
      expect(s.payers).toBeUndefined();
      expect(s.paidById).toBe('ua');
    });

    it('un pagador que ya no está en el grupo sigue visible', () => {
      const p = abrir(gasto({ payers: [{ userId: 'ua', amount: 60000 }, { userId: 'uc', amount: 40000 }] }), ['ua', 'ub'], skin);
      p.abrirPagadores();
      expect(p.r.getAllByText('nombre-uc').length).toBeGreaterThan(0);
      expect(p.r.getByDisplayValue('400')).toBeTruthy();
    });
  });

  describe('cambia el monto y no el reparto: participan los mismos', () => {
    const casos: [string, Partial<Expense>, Record<string, number>][] = [
      ['equal', {}, { ua: 60000, ub: 60000 }],
      ['percentage', { splitMode: 'percentage', splits: partes(['ua', 70000], ['ub', 30000]) }, { ua: 84000, ub: 36000 }],
      ['custom', { splitMode: 'custom', splits: partes(['ua', 25000], ['ub', 75000]) }, { ua: 30000, ub: 90000 }],
      ['shares', { splitMode: 'shares', splits: partes(['ua', 50000], ['ub', 25000], ['uc', 25000]) }, { ua: 60000, ub: 30000, uc: 30000 }],
    ];
    it.each(casos)('%s', (modo, over, esperado) => {
      const p = abrir(gasto(over), modo === 'equal' ? ['ua', 'ub', 'uc'] : ['ua', 'ub'], skin);
      p.monto('1200');
      const s = p.guardar();
      expect(s.amount).toBe(120000);
      expect(montos(s)).toEqual(esperado);
      expect(s.splitMode).toBe(modo);
    });

    it('con un miembro nuevo en el grupo, el nuevo no entra', () => {
      const p = abrir(gasto({}), ['ua', 'ub', 'uc'], skin);
      p.monto('1200');
      expect(montos(p.guardar())).toEqual({ ua: 60000, ub: 60000 });
    });

    it('percentage con miembro nuevo y porcentajes que no cierran en dos decimales', () => {
      const p = abrir(gasto({ splitMode: 'percentage', splits: TERCIOS }), ['ua', 'ub', 'uc', 'ud'], skin);
      p.monto('2000');
      const s = p.guardar();
      expect(Object.keys(montos(s)).sort()).toEqual(['ua', 'ub', 'uc']);
      expect(s.splits.reduce((a, x) => a + x.amount, 0)).toBe(200000);
    });
  });

  describe('cambia el reparto a propósito', () => {
    it('percentage muestra a los participantes y a los miembros nuevos en 0 %', () => {
      const p = abrir(gasto({}), ['ua', 'ub', 'uc'], skin);
      p.abrirReparto();
      fireEvent.press(p.r.getByText('expense.split_mode_percentage'));
      const campos = p.r.getAllByLabelText(/^expense\.percent_of/).map(x => x.props.value);
      expect(campos).toEqual(['50', '50']);
      expect(p.r.getByText('nombre-uc')).toBeTruthy();
      const s = p.guardar();
      expect(s.splitMode).toBe('percentage');
      expect(montos(s)).toEqual({ ua: 50000, ub: 50000 });
    });

    it('al miembro nuevo se le puede dar parte', () => {
      const p = abrir(gasto({}), ['ua', 'ub', 'uc'], skin);
      p.abrirReparto();
      fireEvent.press(p.r.getByText('expense.split_mode_percentage'));
      fireEvent.changeText(p.r.getAllByLabelText(/^expense\.percent_of/)[1]!, '30');
      expect(montos(p.guardar())).toEqual({ ua: 50000, ub: 30000, uc: 20000 });
    });

    it('equal reparte sólo entre los participantes del gasto', () => {
      const p = abrir(gasto({ splitMode: 'custom', splits: partes(['ua', 70000], ['ub', 30000]) }), ['ua', 'ub', 'uc'], skin);
      p.abrirReparto();
      fireEvent.press(p.r.getByText('expense.split_mode_equal'));
      const s = p.guardar();
      expect(s.splitMode).toBe('equal');
      expect(montos(s)).toEqual({ ua: 50000, ub: 50000 });
    });

    it('en partes iguales, un botón suma al miembro nuevo y otro lo saca (T-328)', () => {
      const e = gasto({ amount: 100001, splits: partes(['ua', 50000], ['ub', 50001]) });
      const p = abrir(e, ['ua', 'ub', 'uc'], skin);
      p.abrirReparto();
      fireEvent.press(p.r.getByTestId('sumar-uc'));
      fireEvent.press(p.r.getByTestId('quitar-uc'));
      fireEvent.press(p.r.getByTestId('sumar-uc'));
      const s = p.guardar();
      expect(s.splitMode).toBe('equal');
      expect(s.splits.map(x => x.userId).sort()).toEqual(['ua', 'ub', 'uc']);
      expect(s.splits.reduce((a, x) => a + x.amount, 0)).toBe(100001);
      expect(Math.max(...s.splits.map(x => x.amount)) - Math.min(...s.splits.map(x => x.amount))).toBeLessThanOrEqual(1);
    });

    it('sumarlo y sacarlo deja el gasto idéntico', () => {
      const e = gasto({ amount: 100001, splits: partes(['ua', 50000], ['ub', 50001]) });
      const p = abrir(e, ['ua', 'ub', 'uc'], skin);
      p.abrirReparto();
      fireEvent.press(p.r.getByTestId('sumar-uc'));
      fireEvent.press(p.r.getByTestId('quitar-uc'));
      expect(nucleo(p.guardar())).toStrictEqual(nucleo(e));
    });

    it('sin miembros nuevos, o en porcentaje, no hay botón', () => {
      const p = abrir(gasto(), ['ua', 'ub'], skin);
      p.abrirReparto();
      expect(p.r.queryByTestId(/^sumar-/)).toBeNull();
      p.r.unmount();
      const q = abrir(gasto(), ['ua', 'ub', 'uc'], skin);
      q.abrirReparto();
      expect(q.r.getByTestId('sumar-uc')).toBeTruthy();
      fireEvent.press(q.r.getByText('expense.split_mode_percentage'));
      expect(q.r.queryByTestId('sumar-uc')).toBeNull();
    });

    it('volver al modo guardado recupera el reparto tal cual', () => {
      const e = gasto({ splitMode: 'custom', splits: partes(['ua', 70000], ['ub', 30000]) });
      const p = abrir(e, ['ua', 'ub'], skin);
      p.abrirReparto();
      fireEvent.press(p.r.getByText('expense.split_mode_equal'));
      fireEvent.press(p.r.getByText('expense.split_mode_custom'));
      expect(nucleo(p.guardar())).toStrictEqual({ ...nucleo(e), payers: undefined });
    });

    it('tocar la pestaña ya elegida no resetea los porcentajes', () => {
      const e = gasto({ splitMode: 'percentage', splits: partes(['ua', 70000], ['ub', 30000]) });
      const p = abrir(e, ['ua', 'ub'], skin);
      p.abrirReparto();
      fireEvent.press(p.r.getByText('expense.split_mode_percentage'));
      expect(montos(p.guardar())).toEqual({ ua: 70000, ub: 30000 });
    });
  });

  describe('lo que se ve es lo que se guarda', () => {
    it.each(['custom', 'shares'] as const)('un gasto %s no se muestra como partes iguales', modo => {
      const p = abrir(gasto({ splitMode: modo, splits: partes(['ua', 70000], ['ub', 30000]) }), ['ua', 'ub'], skin);
      if (skin === 'aero') {
        expect(p.r.getByText(`expense.phrase_${modo}`)).toBeTruthy();
        expect(p.r.queryByText('expense.phrase_equally')).toBeNull();
      } else {
        expect(p.r.getByRole('tab', { name: `expense.split_mode_${modo}`, selected: true })).toBeTruthy();
      }
    });
  });

  describe('llega por sync un cambio ajeno con el formulario abierto', () => {
    const remoto: Partial<Expense> = {
      amount: 300000, paidById: 'ub', splitMode: 'custom', splits: partes(['ua', 100000], ['ub', 200000]), updatedAt: 5,
    };
    const llega = (cambio: Partial<Expense>) => act(() => {
      useExpenseStore.setState(st => ({ expenses: st.expenses.map(e => ({ ...e, ...cambio })) }));
    });

    it('cambiar sólo la descripción no pisa la plata del otro', () => {
      const p = abrir(gasto(), ['ua', 'ub'], skin);
      llega(remoto);
      p.describir();
      const s = p.guardar();
      expect(s.description).toBe('Cena con postre');
      expect(s.amount).toBe(300000);
      expect(nucleo(s)).toStrictEqual({ paidById: 'ub', payers: undefined, splitMode: 'custom', splits: remoto.splits });
    });

    it('cambiar el monto no pisa la nota ni la descripción del otro', () => {
      const p = abrir(gasto(), ['ua', 'ub'], skin);
      llega({ description: 'Cena del viernes', note: 'con vino' });
      p.monto('1200');
      const s = p.guardar();
      expect([s.description, s.note, s.amount]).toEqual(['Cena del viernes', 'con vino', 120000]);
      expect(montos(s)).toEqual({ ua: 60000, ub: 60000 });
    });

    it('si toqué la plata, va entera la mía: las partes cierran con el total', () => {
      const p = abrir(gasto(), ['ua', 'ub'], skin);
      llega(remoto);
      p.monto('1200');
      const s = p.guardar();
      expect(s.amount).toBe(120000);
      expect(s.paidById).toBe('ua');
      expect(s.splits.reduce((a, x) => a + x.amount, 0)).toBe(120000);
    });
  });

  describe('T-334', () => {
    const botones = () => (Alert.alert as jest.Mock).mock.calls.at(-1)![2] as { text: string; onPress?: () => void }[];
    const borradoPorOtro = () => act(() => {
      useExpenseStore.setState(st => ({ expenses: st.expenses.map(e => ({ ...e, isDeleted: true, deletedById: 'ub' })) }));
    });
    const miembrosAhora = (ids: string[]) => act(() => { useGroupStore.setState({ groups: [grupo(ids)] }); });

    it('borrado por otro mientras edito: avisa, no guarda y conserva lo escrito', () => {
      (router.back as jest.Mock).mockClear();
      const p = abrir(gasto(), ['ua', 'ub'], skin);
      p.describir();
      borradoPorOtro();
      const s = p.guardar();
      expect([s.isDeleted, s.description]).toEqual([true, 'Cena']);
      expect((Alert.alert as jest.Mock).mock.calls.at(-1)![0]).toBe('expense.deleted_while_editing_title');
      expect(router.back).not.toHaveBeenCalled();
      expect(p.r.getByDisplayValue('Cena con postre')).toBeTruthy();
      // Cancelar deja el formulario como estaba, y «Guardar» sigue andando.
      (Alert.alert as jest.Mock).mockClear();
      p.guardar();
      expect(Alert.alert).toHaveBeenCalledTimes(1);
    });

    it('…y desde el aviso se restaura con mis cambios', () => {
      (router.back as jest.Mock).mockClear();
      const p = abrir(gasto(), ['ua', 'ub'], skin);
      p.describir();
      borradoPorOtro();
      p.guardar();
      act(() => { botones().find(b => b.text === 'expense.restore_and_save')!.onPress!(); });
      const s = useExpenseStore.getState().expenses[0]!;
      expect([s.isDeleted, s.description, s.restoredById]).toEqual([false, 'Cena con postre', 'ua']);
      expect(router.back).toHaveBeenCalledTimes(1);
    });

    it('…y vuelven los comentarios borrados con el gasto, no los borrados antes', () => {
      const comentario = (id: string, isDeleted = false) => ({
        id, expenseId: 'e1', authorId: 'ub', text: id, createdAt: 1, updatedAt: 1, isDeleted,
      });
      useCommentStore.setState({ comments: [comentario('a'), comentario('viejo', true)], isLoading: false });
      const p = abrir(gasto(), ['ua', 'ub'], skin);
      p.describir();
      act(() => {
        useExpenseStore.getState().updateExpense('e1', { isDeleted: true, deletedById: 'ub' });
        useCommentStore.getState().removeForExpense('e1');
      });
      p.guardar();
      act(() => { botones().find(b => b.text === 'expense.restore_and_save')!.onPress!(); });
      expect(useCommentStore.getState().comments.filter(x => !x.isDeleted).map(x => x.id)).toEqual(['a']);
      expect(useExpenseStore.getState().expenses[0]!.description).toBe('Cena con postre');
    });

    it('el sumado que sale del grupo antes de guardar no entra, y la pantalla lo muestra', () => {
      const e = gasto({ amount: 100001, splits: partes(['ua', 50000], ['ub', 50001]) });
      const p = abrir(e, ['ua', 'ub', 'uc'], skin);
      p.abrirReparto();
      fireEvent.press(p.r.getByTestId('sumar-uc'));
      miembrosAhora(['ua', 'ub']);
      expect(p.r.queryByTestId(/^(sumar|quitar)-uc/)).toBeNull();
      expect(nucleo(p.guardar())).toStrictEqual(nucleo(e));
    });

    it('lo sumado sigue al ir a porcentaje y volver', () => {
      const p = abrir(gasto(), ['ua', 'ub', 'uc'], skin);
      p.abrirReparto();
      fireEvent.press(p.r.getByTestId('sumar-uc'));
      fireEvent.press(p.r.getByText('expense.split_mode_percentage'));
      fireEvent.press(p.r.getByText('expense.split_mode_equal'));
      expect(p.r.getByTestId('quitar-uc')).toBeTruthy();
      expect(p.guardar().splits.map(x => x.userId).sort()).toEqual(['ua', 'ub', 'uc']);
    });

    it.each(['percentage', 'custom'] as const)('sumar en iguales y volver a %s deja lo guardado', modo => {
      const e = gasto({ splitMode: modo, splits: partes(['ua', 70000], ['ub', 30000]) });
      const p = abrir(e, ['ua', 'ub', 'uc'], skin);
      p.abrirReparto();
      fireEvent.press(p.r.getByText('expense.split_mode_equal'));
      fireEvent.press(p.r.getByTestId('sumar-uc'));
      fireEvent.press(p.r.getByText(`expense.split_mode_${modo}`));
      expect(nucleo(p.guardar())).toStrictEqual({ ...nucleo(e), payers: undefined });
    });

    it('con 1 centavo, los sumados que quedan en 0 también se guardan', () => {
      const p = abrir(gasto({ amount: 1, splits: partes(['ua', 1], ['ub', 0]) }), ['ua', 'ub', 'uc', 'ud'], skin);
      p.abrirReparto();
      fireEvent.press(p.r.getByTestId('sumar-uc'));
      fireEvent.press(p.r.getByTestId('sumar-ud'));
      const s = p.guardar();
      expect(s.splits.map(x => x.userId).sort()).toEqual(['ua', 'ub', 'uc', 'ud']);
      expect(s.splits.reduce((a, x) => a + x.amount, 0)).toBe(1);
    });
  });

  it('no se puede cambiar de grupo al editar', () => {
    const p = abrir(gasto({}), ['ua', 'ub'], skin);
    const chip = p.r.queryByText('Viaje');
    if (chip) fireEvent.press(chip);
    expect(p.r.queryByText('expense.select_group')).toBeNull();
  });
});

/** Editar sin tocar plata deja idénticas las deudas, con semilla fija. */
describe('propiedad: editar sin tocar plata no mueve deudas', () => {
  let semilla = 20261226;
  const azar = (n: number) => {
    semilla = (semilla * 1103515245 + 12345) % 2147483648;
    return Math.floor((semilla / 2147483648) * n);
  };
  const IDS = ['ua', 'ub', 'uc', 'ud'];
  const alguno = () => {
    const x = IDS.filter(() => azar(2) === 1);
    return x.length > 0 ? x : [IDS[azar(IDS.length)]!];
  };
  const trocear = (total: number, ids: string[]) => {
    let resto = total;
    return ids.map((id, i) => {
      const m = i === ids.length - 1 ? resto : azar(resto + 1);
      resto -= m;
      return [id, m] as const;
    });
  };

  it('30 gastos generados', () => {
    for (let i = 0; i < 30; i++) {
      const amount = 1 + azar(5_000_000);
      const participantes = alguno();
      const pagan = alguno();
      const pagadores = trocear(amount, pagan).filter(([, m]) => m > 0).map(([userId, m]) => ({ userId, amount: m }));
      const e = gasto({
        amount,
        splitMode: (['equal', 'percentage', 'custom', 'shares'] as const)[azar(4)],
        splits: trocear(amount, participantes).map(([userId, m]) => ({ userId, amount: m, isPaid: false })),
        paidById: pagadores[0]!.userId,
        payers: pagadores.length > 1 ? pagadores : undefined,
      });
      // El grupo de hoy no tiene por qué ser el de entonces.
      const miembros = [...new Set(['ua', ...alguno()])];
      const antes = deudasDelGrupo([e], [], IDS);
      const p = abrir(e, miembros, azar(2) === 0 ? 'aero' : 'default');
      p.describir();
      const s = p.guardar();
      p.r.unmount();
      expect({ i, d: s.description }).toEqual({ i, d: 'Cena con postre' });
      expect({ i, deudas: deudasDelGrupo([s], [], IDS) }).toEqual({ i, deudas: antes });
    }
  });
});
