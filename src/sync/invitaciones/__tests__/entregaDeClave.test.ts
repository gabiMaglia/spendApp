import { publishClaim, processInvite, reintentarEntregas } from '../inviteEngine';
import { createInvite, type GroupInvite } from '../groupInvite';
import { deviceId } from '@/src/sync/motor/cursor';
import { saveInvite, listPendingJoins } from '@/src/store/identityStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import type { Group } from '@/src/types/models';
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
  __estado: { sinRed: boolean };
  __reset: () => void;
};

beforeEach(() => {
  relayMock.__reset();
  olvidarTelefonos();
});
afterEach(() => jest.restoreAllMocks());

const delGrupo = () => useGroupStore.getState().getById('g1')!;
const cambiar = (datos: Partial<Group>) =>
  useGroupStore.setState({ groups: [{ ...delGrupo(), ...datos }] });
const vence = (invite: GroupInvite) => jest.spyOn(Date, 'now').mockReturnValue(invite.expiresAt + 60_000);

/** Ana suma a Beto pero la clave no sale: se corta la red justo para el envío. */
async function altaSinEntrega(): Promise<{ invite: GroupInvite; clave: string }> {
  const { invite, clave } = anaInvita();
  usar('beto', BETO);
  await publishClaim(invite, 'dev-beto');
  usar('ana', ANA);
  relayMock.__estado.sinRed = true;
  await processInvite(invite, deviceId());
  relayMock.__estado.sinRed = false;
  expect(delGrupo().memberIds).toContain(BETO.id);
  return { invite, clave };
}

async function betoLee(invite: GroupInvite): Promise<string | undefined> {
  usar('beto', BETO);
  await processInvite(invite, 'dev-beto');
  return useGroupKeyStore.getState().getKey('g1')?.key;
}

describe('T-356 · la entrega de la clave que no salió', () => {
  it('el poll la reintenta hasta que sale', async () => {
    const { invite, clave } = await altaSinEntrega();

    relayMock.__estado.sinRed = true;
    await reintentarEntregas(deviceId());
    relayMock.__estado.sinRed = false;
    await reintentarEntregas(deviceId());

    expect(await betoLee(invite)).toBe(clave);
  });

  it('sale igual con la invitación ya vencida, y quien pidió entrar la sigue esperando', async () => {
    const { invite, clave } = await altaSinEntrega();
    vence(invite);

    await reintentarEntregas(deviceId());

    usar('beto', BETO);
    expect(listPendingJoins().map(i => i.token)).toContain(invite.token);
    expect(await betoLee(invite)).toBe(clave);
  });

  it.each<[string, () => void]>([
    ['lo expulsaron o salió', () => useGroupStore.getState().leaveGroup('g1', BETO.id)],
    ['el grupo se borró', () => cambiar({ isDeleted: true })],
    ['el grupo se traspasó', () => cambiar({ supersededByGroupId: 'g2' })],
  ])('se cancela si %s', async (_caso, pasa) => {
    const { invite } = await altaSinEntrega();
    const antes = delGrupo();
    pasa();

    await reintentarEntregas(deviceId());
    // Aunque el grupo vuelva a quedar como estaba, ya no hay nada pendiente.
    useGroupStore.setState({ groups: [antes] });
    await reintentarEntregas(deviceId());

    expect(await betoLee(invite)).toBeUndefined();
  });

  it('un link nuevo del mismo teléfono entra aunque ya figure como miembro', async () => {
    const { invite, clave } = await altaSinEntrega();
    const reloj = vence(invite);
    const nuevo = createInvite('g1', 'Viaje', invite.inviterFingerprint);
    saveInvite(nuevo);
    usar('beto', BETO);
    await publishClaim(nuevo, 'dev-beto');
    usar('ana', ANA);

    await processInvite(nuevo, deviceId());

    expect(await betoLee(nuevo)).toBe(clave);
    reloj.mockRestore();
  });

  it('un link nuevo a su nombre desde OTRO teléfono sigue rechazado', async () => {
    const { invite } = await altaSinEntrega();
    const nuevo = createInvite('g1', 'Viaje', invite.inviterFingerprint);
    saveInvite(nuevo);
    usar('otro', BETO);
    await publishClaim(nuevo, 'dev-otro');
    usar('ana', ANA);

    await processInvite(nuevo, deviceId());

    usar('otro', BETO);
    await processInvite(nuevo, 'dev-otro');
    expect(useGroupKeyStore.getState().getKey('g1')).toBeUndefined();
  });
});

describe('T-357 · grupo traspasado', () => {
  it('una invitación abierta ya no admite ahí', async () => {
    const { invite } = anaInvita();
    usar('beto', BETO);
    await publishClaim(invite, 'dev-beto');
    usar('ana', ANA);
    cambiar({ supersededByGroupId: 'g2' });

    await processInvite(invite, deviceId());

    expect(delGrupo().memberIds).not.toContain(BETO.id);
    expect(await betoLee(invite)).toBeUndefined();
  });
});
