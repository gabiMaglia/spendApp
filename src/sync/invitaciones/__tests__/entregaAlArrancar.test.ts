/** T-356: al abrir la app, la clave pendiente no puede salir antes de leer el buzón. */
import { publishClaim, processInvite } from '../inviteEngine';
import type { GroupInvite } from '../groupInvite';
import { publishToGroup } from '@/src/sync/motor/relaySync';
import { startRelay, stopRelay } from '@/src/sync/motor/relayEngine';
import { deviceId } from '@/src/sync/motor/cursor';
import { listarEntregas } from '@/src/store/entregasStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { ANA, BETO, anaInvita, olvidarTelefonos, usar } from '@/src/test-utils/telefonosDeInvitacion';

jest.mock('@/src/sync/adaptadores/supabase/relay', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/src/test-utils/relayDeMentira').relayDeMentira());

jest.mock('@/src/sync/sesion/relaySession', () => ({
  ensureRelaySession: jest.fn(async () => 'anonymous'),
  bindAuthRefreshToAppState: jest.fn(() => jest.fn()),
  haySesionEnCurso: jest.fn(() => false),
}));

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
afterEach(() => {
  stopRelay();
  jest.restoreAllMocks();
});

/** La clave quedó sin salir y, después, otro teléfono expulsa a Beto. */
async function pendienteYExpulsadoDesdeOtroTelefono(): Promise<GroupInvite> {
  const { invite } = anaInvita();
  usar('beto', BETO);
  await publishClaim(invite, 'dev-beto');
  usar('ana', ANA);
  relayMock.__estado.sinRed = true;
  await processInvite(invite, deviceId());
  relayMock.__estado.sinRed = false;

  const antes = useGroupStore.getState().groups;
  useGroupStore.getState().leaveGroup('g1', BETO.id);
  expect((await publishToGroup('g1', ANA.id, 'dev-otro')).ok).toBe(true);
  useGroupStore.setState({ groups: antes });
  return invite;
}

async function abrirLaApp(): Promise<void> {
  await startRelay();
  // El reintento corre en paralelo al arranque: se espera a que resuelva.
  for (let i = 0; i < 200 && listarEntregas().some(e => !e.enviada); i++) {
    await new Promise(r => setTimeout(r, 25));
  }
}

async function claveDeBeto(invite: GroupInvite): Promise<string | undefined> {
  usar('beto', BETO);
  await processInvite(invite, 'dev-beto');
  return useGroupKeyStore.getState().getKey('g1')?.key;
}

it.each([['vencido', true], ['dentro de las 48 h', false]])(
  'link %s: quien fue expulsado desde otro teléfono no recibe la clave', async (_caso, vencido) => {
    const invite = await pendienteYExpulsadoDesdeOtroTelefono();
    const reloj = vencido
      ? jest.spyOn(Date, 'now').mockReturnValue(invite.expiresAt + 60_000)
      : undefined;

    await abrirLaApp();

    expect(useGroupStore.getState().getById('g1')!.memberIds).not.toContain(BETO.id);
    expect(listarEntregas().filter(e => e.enviada)).toEqual([]);
    expect(await claveDeBeto(invite)).toBeUndefined();
    reloj?.mockRestore();
  });
