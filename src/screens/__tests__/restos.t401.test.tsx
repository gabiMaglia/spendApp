/** T-401: lo que QA dejó sobre T-399. */
import { act, renderHook } from '@testing-library/react-native';
import { Alert, type AlertButton } from 'react-native';

import { ofrecerFusionDeInvitado } from '@/src/screens/auth/fusionDeInvitado';
import { useAccionesDeRecurrente } from '@/src/screens/recurrentes/hooks/useAccionesDeRecurrente';
import { recordGuestAccount, useAuthStore } from '@/src/store/authStore';
import { writeJournal, clearJournal } from '@/src/store/deleteJournal';
import { mergeAccounts } from '@/src/store/accountLink';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePersonalStore } from '@/src/store/personalStore';
import { materializeRecurring } from '@/src/services/materializeRecurring';
import es from '@/src/i18n/locales/es.json';
import en from '@/src/i18n/locales/en.json';
import pt from '@/src/i18n/locales/pt.json';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), deviceId: () => 'd', startRelay: jest.fn(),
}));
jest.mock('@/src/store/accountLink', () => ({
  ...jest.requireActual('@/src/store/accountLink'), mergeAccounts: jest.fn(),
}));
jest.mock('@/src/store/session', () => ({
  ...jest.requireActual('@/src/store/session'), rehidratarTrasFusion: jest.fn(),
}));

const ana = { id: 'ana', name: 'Ana', email: 'a@t.com', authProvider: 'google' } as any;
const t = ((k: string) => k) as never;

let alerta: jest.SpyInstance;
const avisos = () => alerta.mock.calls as [string, string?, AlertButton[]?][];

beforeEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
  alerta = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  clearJournal();
  useAuthStore.setState({ currentUser: ana });
  useArchiveStore.setState({ archivedIds: [], reasons: {} } as never);
  useExpenseStore.setState({ expenses: [] });
  usePersonalStore.setState({ entries: [] });
});

describe('QA-1: oferta del invitado con un borrado que ya salió', () => {
  const diario = (salio: boolean) => writeJournal({ accountId: 'ana', pendientes: [], salio } as never);
  beforeEach(() => { recordGuestAccount('invitado-1'); });

  it('al volver a entrar se ofrece en el momento y se puede sumar', () => {
    diario(true);
    useAuthStore.setState({ currentUser: null });   // el login ofrece antes de `setUser`
    ofrecerFusionDeInvitado(t, 'ana', 'Ana');
    expect(avisos()).toHaveLength(1);
    useAuthStore.setState({ currentUser: ana });
    act(() => { avisos()[0]![2]!.at(-1)!.onPress!(); });
    expect(mergeAccounts).toHaveBeenCalledWith('invitado-1', 'ana');
  });

  it('si nunca llegó a salir, la cuenta se va a borrar: no se ofrece', () => {
    diario(false);
    ofrecerFusionDeInvitado(t, 'ana', 'Ana');
    expect(avisos()).toHaveLength(0);
  });

  it('si no volvió a entrar, aceptar no copia', () => {
    diario(true);
    useAuthStore.setState({ currentUser: null });
    ofrecerFusionDeInvitado(t, 'ana', 'Ana');
    act(() => { avisos()[0]![2]!.at(-1)!.onPress!(); });
    expect(mergeAccounts).not.toHaveBeenCalled();
  });
});

describe('QA-2: cancelar un recurrente sólo anuncia las vencidas si se van a cargar', () => {
  const grupo = (extra = {}) => ({
    id: 'g1', name: 'G', currency: 'ARS', memberIds: ['ana', 'beto'], miembros: {}, createdById: 'ana',
    createdAt: 1, updatedAt: 1, isDeleted: false, ...extra,
  }) as any;
  const HACE = Date.now() - 100 * 24 * 3600 * 1000;
  const plantilla = (extra = {}) => ({
    id: 'r1', groupId: 'g1', description: 'Alquiler', amount: 1000, currency: 'ARS', paidById: 'ana',
    splitMode: 'equal', memberIds: ['ana', 'beto'], category: 'home', isActive: true,
    rule: { frequency: 'monthly', startDate: HACE }, createdById: 'ana', createdAt: HACE,
    updatedAt: HACE, isDeleted: false, lastMaterializedAt: null, ...extra,
  }) as any;

  const cuerpo = (p: any) => {
    const { result } = renderHook(() => useAccionesDeRecurrente());
    act(() => result.current.cancelar(p));
    return avisos().at(-1)![1];
  };
  beforeEach(() => { useGroupStore.setState({ groups: [grupo()] }); });

  it('con cuotas vencidas lo dice, en grupo y en lo personal', () => {
    expect(cuerpo(plantilla())).toBe('recurrentes.cancel_body_group');
    expect(cuerpo(plantilla({ groupId: '' }))).toBe('recurrentes.cancel_body_personal');
  });

  it.each([
    ['al día', () => plantilla({ lastMaterializedAt: Date.now() })],
    ['pausada', () => plantilla({ isActive: false })],
    ['el pagador ya no está', () => plantilla({ paidById: 'caro' })],
    ['grupo borrado', () => { useGroupStore.setState({ groups: [grupo({ isDeleted: true })] }); return plantilla(); }],
    ['grupo archivado', () => { useArchiveStore.setState({ archivedIds: ['g1'] }); return plantilla(); }],
    ['las vencidas ya están cargadas', () => {
      const p = plantilla();
      useExpenseStore.setState({ expenses: materializeRecurring([p], Date.now()).expenses });
      return p;
    }],
  ])('%s: no lo dice', (_c, armar) => {
    expect(cuerpo(armar())).toBe('recurrentes.cancel_body_group_al_dia');
  });

  it.each([['es', es, /vencid/], ['en', en, /overdue/], ['pt', pt, /vencid/]])(
    'el texto al día (%s) no habla de vencidas',
    (_l, textos, vencidas) => {
      for (const k of ['cancel_body_personal_al_dia', 'cancel_body_group_al_dia'] as const) {
        expect((textos.recurrentes as Record<string, string>)[k]).toBeTruthy();
        expect((textos.recurrentes as Record<string, string>)[k]).not.toMatch(vencidas);
      }
    },
  );
});
