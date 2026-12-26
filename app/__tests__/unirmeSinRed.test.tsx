import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import JoinGroupScreen from '@/app/groups/join';
import ContactClaimScreen from '@/app/contact/claim';
import { publishClaim, processInvite } from '@/src/sync/invitaciones/inviteEngine';
import { publishContactClaim, processContactInvite } from '@/src/sync/contactos/contactInviteEngine';
import { listPendingJoins, listPendingContactClaims } from '@/src/store/identityStore';
import { useAuthStore } from '@/src/store/authStore';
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
jest.mock('@/src/store/identityStore', () => ({ listPendingJoins: jest.fn(() => []), listPendingContactClaims: jest.fn(() => []) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({ deviceId: () => 'd1', startRelay: jest.fn(async () => {}), drainNow: jest.fn() }));
jest.mock('@/src/utils/haptics', () => ({ hapticConfirmar: jest.fn(), hapticExito: jest.fn() }));
jest.mock('@/src/store/identityAlias', () => ({ esYo: () => false }));

const casos = [
  { nombre: 'grupo', Pantalla: JoinGroupScreen, ns: 'join', enviar: publishClaim as jest.Mock, leer: processInvite as jest.Mock, pendientes: listPendingJoins as jest.Mock, token: 'tk' },
  { nombre: 'contacto', Pantalla: ContactClaimScreen, ns: 'contact.claim', enviar: publishContactClaim as jest.Mock, leer: processContactInvite as jest.Mock, pendientes: listPendingContactClaims as jest.Mock, token: 'ck' },
];

beforeEach(() => useAuthStore.setState({ currentUser: { id: 'u1', name: 'A' } as User }));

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

  it('si el pedido no puede salir nunca, lo dice', async () => {
    enviar.mockResolvedValue(false);
    pendientes.mockReturnValue([]);
    const s = render(<Pantalla />);
    fireEvent.press(s.getByText(`${ns}.accept`));
    await waitFor(() => expect(s.getByText(`${ns}.invalid_title`)).toBeTruthy());
  });
});
