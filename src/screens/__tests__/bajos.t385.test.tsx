/** T-385: cámara negada, cuentas borradas, letra grande y la oferta del invitado. */
import React from 'react';
import { Alert, AppState, Linking, ScrollView } from 'react-native';
import { fireEvent, render, renderHook } from '@testing-library/react-native';

import AddContactScreen from '@/app/contact/add';
import ContactClaimScreen from '@/app/contact/claim';
import JoinGroupScreen from '@/app/groups/join';
import NewGroupScreen from '@/app/groups/new';
import { InvitarPorUsernameSheet } from '@/src/screens/groups/components/InvitarPorUsernameSheet';
import { useContacts } from '@/src/screens/friends/hooks/useContacts';
import { ofrecerFusionPendiente } from '@/src/screens/auth/fusionDeInvitado';
import { declineGuestMerge, recordGuestAccount, useAuthStore } from '@/src/store/authStore';
import { useUserStore } from '@/src/store/userStore';
import { mergeAccounts } from '@/src/store/accountLink';
import { almacenDegradado } from '@/src/utils/secureStorage';
import type { User } from '@/src/types/models';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('react-native-qrcode-svg', () => () => null);
let mockPermiso = { granted: false, canAskAgain: true };
const mockPedir = jest.fn();
const mockReleer = jest.fn();
jest.mock('expo-camera', () => ({
  CameraView: () => null,
  useCameraPermissions: () => [mockPermiso, mockPedir, mockReleer],
}));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  deviceId: () => 'd', startRelay: jest.fn(), schedulePublish: jest.fn(),
  announceGroupToContacts: jest.fn(),
}));
jest.mock('@/src/store/accountLink', () => ({
  ...jest.requireActual('@/src/store/accountLink'), mergeAccounts: jest.fn(),
}));
jest.mock('@/src/store/session', () => ({ rehidratarTrasFusion: jest.fn() }));
jest.mock('@/src/utils/secureStorage', () => ({
  ...jest.requireActual('@/src/utils/secureStorage'), almacenDegradado: jest.fn(() => false),
}));

const usuario = (id: string, name: string, extra: Partial<User> = {}) =>
  ({ id, name, email: `${id}@t.com`, authProvider: 'google', isDeleted: false, createdAt: 1, updatedAt: 1, ...extra }) as User;
const ANA = usuario('ana1', 'Ana');
const BETO = usuario('beto1', 'Beto');
const BORRADA = usuario('gone1', 'Deleted account', { deletedAt: 5 });

beforeEach(() => {
  mockParams = {};
  mockPermiso = { granted: false, canAskAgain: true };
  jest.clearAllMocks();
  useAuthStore.setState({ currentUser: ANA });
  useUserStore.setState({ users: [ANA, BETO, BORRADA] });
});

describe('cámara negada', () => {
  const abrir = () => { mockParams = { mode: 'scan' }; return render(<AddContactScreen />); };

  it('para siempre: el botón abre Ajustes y lo dice', () => {
    mockPermiso = { granted: false, canAskAgain: false };
    const ajustes = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    const s = abrir();
    mockPedir.mockClear();
    expect(s.getByText('contact.cam_permission_blocked')).toBeTruthy();
    fireEvent.press(s.getByRole('button', { name: 'contact.open_settings' }));
    expect(ajustes).toHaveBeenCalled();
    expect(mockPedir).not.toHaveBeenCalled();
  });

  it('al volver de Ajustes se relee el permiso', () => {
    const escuchar = jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: jest.fn() } as never);
    abrir();
    escuchar.mock.calls.forEach(([, avisar]) => (avisar as (e: string) => void)('active'));
    expect(mockReleer).toHaveBeenCalled();
  });

  it('todavía se puede pedir: lo pide', () => {
    const s = abrir();
    mockPedir.mockClear();
    fireEvent.press(s.getByRole('button', { name: 'contact.grant_permission' }));
    expect(mockPedir).toHaveBeenCalled();
  });
});

describe('cuenta borrada', () => {
  it('en contactos se muestra en el idioma de quien mira', () => {
    const { result } = renderHook(() => useContacts());
    expect(result.current.map(u => u.name)).toEqual(['Beto', 'account_delete.anon_name']);
  });

  it('no se ofrece al crear un grupo', () => {
    const s = render(<NewGroupScreen />);
    expect(s.getByText('Beto')).toBeTruthy();
    expect(s.queryByText('Deleted account')).toBeNull();
  });

  it('no se ofrece para sumar a un grupo', () => {
    const s = render(
      <InvitarPorUsernameSheet
        visible onClose={() => {}} title="t" currentUser={ANA}
        group={{ id: 'g', memberIds: ['ana1'] } as never}
        onAddContact={() => {}} onAddWithoutApp={() => {}}
      />,
    );
    expect(s.getByText('Beto')).toBeTruthy();
    expect(s.queryByText('Deleted account')).toBeNull();
  });
});

describe('letra grande', () => {
  const link = { t: 'aa'.repeat(32), f: 'aa'.repeat(16), e: String(Date.now() + 3_600_000), n: 'Grupo' };

  it.each([
    ['unirse a un grupo', JoinGroupScreen, { ...link, g: '550e8400-e29b-41d4-a716-446655440000' }],
    ['agregar un contacto', ContactClaimScreen, { ...link, w: 'aa'.repeat(32) }],
  ] as const)('%s: el cuerpo tiene scroll', (_n, Pantalla, params) => {
    mockParams = params;
    const s = render(<Pantalla />);
    const scroll = s.UNSAFE_getByType(ScrollView);
    // Lo que se toca queda adentro, no sólo la X de arriba.
    expect(scroll.findAll((n: { props: { accessibilityRole?: string } }) => n.props.accessibilityRole === 'button').length).toBeGreaterThan(0);
  });
});

describe('la oferta de sumar los datos de invitado', () => {
  const t = ((k: string) => k) as never;
  const alerta = () => jest.spyOn(Alert, 'alert').mockImplementation(() => {});

  beforeEach(() => { recordGuestAccount('invitado-1'); });

  it('vuelve a aparecer hasta que la persona elige', () => {
    const a = alerta();
    a.mockClear();
    ofrecerFusionPendiente(t);
    ofrecerFusionPendiente(t);
    expect(a).toHaveBeenCalledTimes(2);
    a.mock.calls[1]![2]![1]!.onPress!();
    expect(mergeAccounts).toHaveBeenCalledWith('invitado-1', 'ana1');
    ofrecerFusionPendiente(t);
    expect(a).toHaveBeenCalledTimes(2);
  });

  it('si dijo que no, no vuelve', () => {
    declineGuestMerge();
    const a = alerta();
    a.mockClear();
    ofrecerFusionPendiente(t);
    expect(a).not.toHaveBeenCalled();
  });

  it('no se ofrece estando como invitado ni con el almacén caído', () => {
    const a = alerta();
    a.mockClear();
    useAuthStore.setState({ currentUser: usuario('invitado-1', 'I', { authProvider: 'guest' }) });
    ofrecerFusionPendiente(t);
    useAuthStore.setState({ currentUser: ANA });
    jest.mocked(almacenDegradado).mockReturnValueOnce(true);
    ofrecerFusionPendiente(t);
    expect(a).not.toHaveBeenCalled();
  });
});
