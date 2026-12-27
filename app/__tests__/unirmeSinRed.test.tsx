import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import JoinGroupScreen from '@/app/groups/join';
import ContactClaimScreen from '@/app/contact/claim';
import { publishClaim, processInvite } from '@/src/sync/invitaciones/inviteEngine';
import { publishContactClaim, processContactInvite } from '@/src/sync/contactos/contactInviteEngine';
import { listPendingJoins, listPendingContactClaims } from '@/src/store/identityStore';
import { useAuthStore } from '@/src/store/authStore';
import { setUltimaSesionConocida, __resetSessionStatus } from '@/src/sync/sesion/sessionStatus';
import type { User } from '@/src/types/models';

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
jest.mock('expo-router', () => ({ router: { canGoBack: () => false, replace: jest.fn() }, useLocalSearchParams: () => ({}) }));
jest.mock('@/src/sync/invitaciones/groupInvite', () => ({
  inviteFromParams: () => ({ groupId: 'g1', groupName: 'Viaje', token: 'tk', inviterFingerprint: '', expiresAt: 1 }),
  isInviteExpired: () => false,
}));
jest.mock('@/src/sync/contactos/contactInvite', () => ({
  contactInviteFromParams: () => ({ token: 'ck', fromName: 'Caro', inviterFingerprint: '', expiresAt: 1 }),
  isContactInviteExpired: () => false,
}));
jest.mock('@/src/sync/invitaciones/inviteEngine', () => ({ publishClaim: jest.fn(), processInvite: jest.fn(async () => []) }));
jest.mock('@/src/sync/contactos/contactInviteEngine', () => ({ publishContactClaim: jest.fn(), processContactInvite: jest.fn(async () => false) }));
jest.mock('@/src/store/identityStore', () => ({ listPendingJoins: jest.fn(() => []), listPendingContactClaims: jest.fn(() => []), joinYaUsado: () => false }));
jest.mock('@/src/sync/motor/relayEngine', () => ({ deviceId: () => 'd1', startRelay: jest.fn(async () => {}), drainNow: jest.fn() }));
jest.mock('@/src/utils/haptics', () => ({ hapticConfirmar: jest.fn(), hapticExito: jest.fn() }));
jest.mock('@/src/store/identityAlias', () => ({ esYo: () => false }));

const casos = [
  { nombre: 'grupo', Pantalla: JoinGroupScreen, ns: 'join', enviar: publishClaim as jest.Mock, leer: processInvite as jest.Mock, pendientes: listPendingJoins as jest.Mock, token: 'tk' },
  { nombre: 'contacto', Pantalla: ContactClaimScreen, ns: 'contact.claim', enviar: publishContactClaim as jest.Mock, leer: processContactInvite as jest.Mock, pendientes: listPendingContactClaims as jest.Mock, token: 'ck' },
];

beforeEach(() => {
  __resetSessionStatus();
  useAuthStore.setState({ currentUser: { id: 'u1', name: 'A' } as User });
});
afterEach(() => jest.useRealTimers());

describe.each(casos)('pedido de $nombre sin red (T-316)', ({ Pantalla, ns, enviar, leer, pendientes, token }) => {
  it('no dice «enviado»: dice que se manda cuando haya conexión', async () => {
    enviar.mockResolvedValue(false);
    pendientes.mockReturnValue([{ token }]);
    const s = render(<Pantalla />);
    fireEvent.press(s.getByText(`${ns}.accept`));
    await waitFor(() => expect(s.getByText(`${ns}.unsent_title`)).toBeTruthy());
    expect(s.queryByText(`${ns}.pending_title`)).toBeNull();
    expect(leer).not.toHaveBeenCalled();
  });

  it('sin sesión del buzón no le echa la culpa a la conexión: dice que hay que verificar', async () => {
    setUltimaSesionConocida('none');
    enviar.mockResolvedValue(false);
    pendientes.mockReturnValue([{ token }]);
    const s = render(<Pantalla />);
    fireEvent.press(s.getByText(`${ns}.accept`));
    await waitFor(() => expect(s.getByText(`${ns}.unsent_no_session_body`)).toBeTruthy());
    expect(s.queryByText(`${ns}.unsent_body`)).toBeNull();
  });

  it('si el pedido sale con la pantalla abierta, pasa a «enviado»', async () => {
    jest.useFakeTimers();
    enviar.mockResolvedValue(false);
    pendientes.mockReturnValue([{ token }]);
    const s = render(<Pantalla />);
    fireEvent.press(s.getByText(`${ns}.accept`));
    await waitFor(() => expect(s.getByText(`${ns}.unsent_title`)).toBeTruthy());
    pendientes.mockReturnValue([{ token, claimSentBy: 'u1' }]);
    await act(async () => { await jest.advanceTimersByTimeAsync(2_100); });
    expect(s.getByText(`${ns}.pending_title`)).toBeTruthy();

    // El otro confirma y el pendiente se va de la lista: no vuelve atrás.
    pendientes.mockReturnValue([]);
    await act(async () => { await jest.advanceTimersByTimeAsync(2_100); });
    expect(s.getByText(`${ns}.pending_title`)).toBeTruthy();
    expect(s.queryByText(`${ns}.unsent_title`)).toBeNull();
  });

  it('si el pedido no puede salir nunca, lo dice', async () => {
    enviar.mockResolvedValue(false);
    pendientes.mockReturnValue([]);
    const s = render(<Pantalla />);
    fireEvent.press(s.getByText(`${ns}.accept`));
    await waitFor(() => expect(s.getByText(`${ns}.invalid_title`)).toBeTruthy());
  });
});
