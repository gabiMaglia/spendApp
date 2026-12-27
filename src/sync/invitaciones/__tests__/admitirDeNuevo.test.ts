import { publishClaim, processInvite } from '../inviteEngine';
import { createInvite, deriveInviteTopic, type GroupInvite } from '../groupInvite';
import { publishToGroup } from '@/src/sync/motor/relaySync';
import { marcarConTopic } from '@/src/sync/motor/pendingDrain';
import { deviceId } from '@/src/sync/motor/cursor';
import { saveInvite, joinYaUsado, bajaAlCanjear } from '@/src/store/identityStore';
import { useGroupStore } from '@/src/store/groupStore';
import { createSecureStorage } from '@/src/utils/secureStorage';
import type { User } from '@/src/types/models';
import { ANA, BETO, anaInvita, grupo, olvidarTelefonos, usar } from '@/src/test-utils/telefonosDeInvitacion';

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
afterEach(() => jest.restoreAllMocks());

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
/** Deja pasar un rato, para que lo que sigue sea posterior de verdad. */
const pasaUnRato = () => {
  const ahora = Date.now() + 5_000;
  jest.spyOn(Date, 'now').mockReturnValue(ahora);
};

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
    pasaUnRato();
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

describe('T-354 O-2 · qué baja propia había al canjear', () => {
  it('quien vuelve con la copia donde figura afuera la deja anotada', async () => {
    const invite = await betoEntra();
    usar('beto', BETO);
    useGroupStore.setState({ groups: [{
      ...grupo([ANA.id]), miembros: { [ANA.id]: { estado: 'in', at: 1 }, [BETO.id]: { estado: 'out', at: 7 } },
    }] });

    await processInvite(invite, 'dev-beto');

    expect(bajaAlCanjear(invite.token)).toBe(7);
  });
});

describe('T-361 · expulsar anula para esa persona los links abiertos de antes', () => {
  /** Beto entra con un link y queda otro, sin usar, emitido antes de expulsarlo. */
  async function expulsadoConOtroLink(): Promise<GroupInvite> {
    const primero = await betoEntra();
    const otro = createInvite('g1', 'Viaje', primero.inviterFingerprint);
    saveInvite(otro);
    pasaUnRato();
    sacarABeto();
    return otro;
  }

  async function pide(invite: GroupInvite, telefono: string, quien: User): Promise<void> {
    usar(telefono, quien);
    await publishClaim(invite, `dev-${telefono}`);
    usar('ana', ANA);
    await processInvite(invite, deviceId());
  }

  it('el expulsado no vuelve con el link sin usar', async () => {
    const otro = await expulsadoConOtroLink();

    await pide(otro, 'beto', BETO);

    expect(delGrupo().memberIds).not.toContain(BETO.id);
    expect(await entregas(otro)).toBe(0);
  });

  it('a otra persona ese mismo link le sigue sirviendo', async () => {
    const otro = await expulsadoConOtroLink();

    await pide(otro, 'caro', { ...BETO, id: 'u-caro-4', name: 'Caro' });

    expect(delGrupo().memberIds).toContain('u-caro-4');
  });

  it('con el reloj de este teléfono atrasado, un link posterior a la expulsión admite igual', async () => {
    const primero = await betoEntra();
    // El desfase medido contra el relay: la expulsión queda sellada con la hora corregida.
    createSecureStorage('groupkeys').set('clock_offset_v1', String(10 * 60_000));
    sacarABeto();
    pasaUnRato();
    const nuevo = createInvite('g1', 'Viaje', primero.inviterFingerprint);
    saveInvite(nuevo);

    await pide(nuevo, 'beto', BETO);

    expect(delGrupo().memberIds).toContain(BETO.id);
  });
});
