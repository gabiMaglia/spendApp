import { publishClaim, processInvite } from '../inviteEngine';
import { createInvite, deriveInviteTopic, type GroupInvite } from '../groupInvite';
import { publishToGroup } from '@/src/sync/motor/relaySync';
import { marcarConTopic } from '@/src/sync/motor/pendingDrain';
import { deviceId } from '@/src/sync/motor/cursor';
import { saveInvite, joinYaUsado } from '@/src/store/identityStore';
import { useGroupStore } from '@/src/store/groupStore';
import { ANA, BETO, anaInvita, olvidarTelefonos, usar } from '@/src/test-utils/telefonosDeInvitacion';

jest.mock('@/src/sync/adaptadores/supabase/relay', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/src/test-utils/relayDeMentira').relayDeMentira());

jest.mock('expo-notifications', () => ({
  setNotificationHandler: () => {},
  getPermissionsAsync: async () => ({ granted: true }),
  requestPermissionsAsync: async () => ({ granted: true }),
  scheduleNotificationAsync: async () => 'id',
}));

const relayMock = jest.requireMock('@/src/sync/adaptadores/supabase/relay') as {
  __buzones: Map<string, { sender: string }[]>;
  __reset: () => void;
};

beforeEach(() => {
  relayMock.__reset();
  olvidarTelefonos();
});

const delGrupo = () => useGroupStore.getState().getById('g1')!;
const entregas = async (invite: GroupInvite) =>
  (relayMock.__buzones.get(await deriveInviteTopic(invite.token)) ?? [])
    .filter(e => e.sender === deviceId()).length;

/** Beto pide entrar y Ana lo admite. Deja puesto el teléfono de Ana. */
async function betoEntra(): Promise<GroupInvite> {
  const { invite } = anaInvita();
  usar('beto', BETO);
  await publishClaim(invite, 'dev-beto');
  usar('ana', ANA);
  await processInvite(invite, deviceId());
  expect(delGrupo().memberIds).toContain(BETO.id);
  return invite;
}

const sacarABeto = () => useGroupStore.getState().leaveGroup('g1', BETO.id);

describe('T-354 · el link ya canjeado no reingresa a quien está afuera', () => {
  it.each(['expulsado', 'salió por su cuenta'])('sin restaurar, %s: sigue afuera y no recibe la clave', async () => {
    const invite = await betoEntra();
    sacarABeto();
    const antes = await entregas(invite);

    await processInvite(invite, deviceId());

    expect(delGrupo().memberIds).not.toContain(BETO.id);
    expect(delGrupo().miembros?.[BETO.id]?.estado).toBe('out');
    expect(await entregas(invite)).toBe(antes);
  });

  it('expulsado y respaldo anterior restaurado: lee la expulsión y no lo reingresa', async () => {
    const invite = await betoEntra();
    const respaldo = delGrupo();
    sacarABeto();
    expect((await publishToGroup('g1', ANA.id, deviceId())).ok).toBe(true);
    useGroupStore.setState({ groups: [respaldo] });
    await marcarConTopic(['g1']);
    const antes = await entregas(invite);

    await processInvite(invite, deviceId());

    expect(delGrupo().memberIds).not.toContain(BETO.id);
    expect(await entregas(invite)).toBe(antes);
  });

  it('un link nuevo después de expulsar sí lo admite', async () => {
    const primero = await betoEntra();
    sacarABeto();
    const nuevo = createInvite('g1', 'Viaje', primero.inviterFingerprint);
    saveInvite(nuevo);
    usar('beto', BETO);
    await publishClaim(nuevo, 'dev-beto');
    usar('ana', ANA);

    await processInvite(nuevo, deviceId());

    expect(delGrupo().memberIds).toContain(BETO.id);
    expect(await entregas(nuevo)).toBe(1);
  });

  it('el teléfono del que entra recuerda que ese link ya lo usó', async () => {
    const invite = await betoEntra();
    usar('beto', BETO);
    expect(joinYaUsado(invite.token)).toBe(false);

    await processInvite(invite, 'dev-beto');

    expect(joinYaUsado(invite.token)).toBe(true);
  });
});
