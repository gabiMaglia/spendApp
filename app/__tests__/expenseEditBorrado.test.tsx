import { act, fireEvent } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { router } from 'expo-router';
import { useGroupStore } from '@/src/store/groupStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useCommentStore } from '@/src/store/commentStore';
import * as topes from '@/src/services/topeDeRegistro';
import { abrir, gasto, grupo, nucleo, partes } from '@/src/test-utils/editarGasto';

/** T-334: borrado por otro con el formulario abierto, y los sumados. */

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn() },
  useLocalSearchParams: () => ({ expenseId: 'e1' }),
}));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  announceGroupToContacts: jest.fn(), schedulePublish: jest.fn(), deviceId: () => 'dev-1',
}));

describe.each(['aero', 'default'] as const)('editar un gasto (skin %s)', skin => {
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

    it('con el aviso abierto el sumado sale del grupo: restaurar no lo guarda', () => {
      const p = abrir(gasto(), ['ua', 'ub', 'uc'], skin);
      p.abrirReparto();
      fireEvent.press(p.r.getByTestId('sumar-uc'));
      borradoPorOtro();
      p.guardar();
      miembrosAhora(['ua', 'ub']);
      act(() => { botones().find(b => b.text === 'expense.restore_and_save')!.onPress!(); });
      const s = useExpenseStore.getState().expenses[0]!;
      expect(s.isDeleted).toBe(false);
      expect(s.splits.map(x => x.userId).sort()).toEqual(['ua', 'ub']);
    });

    it('si el guardado se rechaza, el gasto tampoco se restaura', () => {
      useCommentStore.setState({
        comments: [{ id: 'a', expenseId: 'e1', authorId: 'ub', text: 'a', createdAt: 1, updatedAt: 1, isDeleted: false }],
        isLoading: false,
      });
      const p = abrir(gasto(), ['ua', 'ub'], skin);
      p.describir();
      act(() => {
        useExpenseStore.getState().updateExpense('e1', { isDeleted: true, deletedById: 'ub' });
        useCommentStore.getState().removeForExpense('e1');
      });
      p.guardar();
      const rechazo = jest.spyOn(topes, 'motivoDeExceso').mockReturnValue('sync.x');
      act(() => { botones().find(b => b.text === 'expense.restore_and_save')!.onPress!(); });
      rechazo.mockRestore();
      expect(useExpenseStore.getState().expenses[0]!.isDeleted).toBe(true);
      expect(useCommentStore.getState().comments[0]!.isDeleted).toBe(true);
    });

    it.each([
      ['se archiva', 'groups.archived_readonly_title', () => useArchiveStore.getState().setArchived('g1', true, 'limit')],
      ['ya no está', 'expense.group_unavailable_title', () => useGroupStore.setState({ groups: [] })],
      ['me saca', 'expense.group_unavailable_title', () => miembrosAhora(['ub'])],
    ])('con el aviso abierto el grupo %s: lo dice y no restaura', (_n, titulo, pasa) => {
      (router.back as jest.Mock).mockClear();
      useArchiveStore.setState({ archivedIds: [], reasons: {} });
      const p = abrir(gasto(), ['ua', 'ub'], skin);
      p.describir();
      borradoPorOtro();
      p.guardar();
      const restaurar = botones().find(b => b.text === 'expense.restore_and_save')!.onPress!;
      act(() => { pasa(); });
      (Alert.alert as jest.Mock).mockClear();
      act(() => { restaurar(); });
      expect((Alert.alert as jest.Mock).mock.calls.map(x => x[0])).toEqual([titulo]);
      expect(useExpenseStore.getState().expenses[0]!.isDeleted).toBe(true);
      expect(router.back).not.toHaveBeenCalled();
      expect(p.r.getByDisplayValue('Cena con postre')).toBeTruthy();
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
});
