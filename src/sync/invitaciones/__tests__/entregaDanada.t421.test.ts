import { publishClaim, processInvite, reintentarEntregas } from '@/src/sync/invitaciones/inviteEngine';
import { createInvite, type GroupInvite } from '@/src/sync/invitaciones/groupInvite';
import { deviceId } from '@/src/sync/motor/cursor';
import { K_ENTREGAS, listarEntregas, type Entrega } from '@/src/store/entregasStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { saveInvite } from '@/src/store/identityStore';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { ANA, BETO, anaInvita, olvidarTelefonos, usar } from '@/src/test-utils/telefonosDeInvitacion';

/**
 * T-421: una entrega que quedó mal guardada no se puede mandar nunca. No puede
 * frenar a las sanas ni hacer releer su grupo en cada vuelta.
 */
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
  __estado: { sinRed: boolean; leidos: string[] };
  __buzones: Map<string, { sender: string }[]>;
  __reset: () => void;
};

beforeEach(() => { relayMock.__reset(); olvidarTelefonos(); });

const enDisco = (lista: unknown) =>
  createSecureStorage('groupkeys').set(`${K_ENTREGAS}::u:${ANA.id}`, JSON.stringify(lista));

/** Ana sumó a Beto y la clave no salió; delante queda un registro dañado. */
async function pendienteCon(danar: (sana: Entrega) => unknown): Promise<{ invite: GroupInvite; clave: string }> {
  const { invite, clave } = anaInvita();
  usar('beto', BETO);
  await publishClaim(invite, 'dev-beto');
  usar('ana', ANA);
  relayMock.__estado.sinRed = true;
  await processInvite(invite, deviceId());
  relayMock.__estado.sinRed = false;
  const [sana] = listarEntregas();
  enDisco([danar(sana!), sana]);
  return { invite, clave };
}

async function betoLee(invite: GroupInvite): Promise<string | undefined> {
  usar('beto', BETO);
  await processInvite(invite, 'dev-beto');
  return useGroupKeyStore.getState().getKey('g1')?.key;
}

const casos: [string, (e: Entrega) => unknown][] = [
  ['sin la clave del teléfono', e => ({ ...e, token: 'otro', wrapPublicKey: undefined })],
  ['con la clave en null', e => ({ ...e, token: 'otro', wrapPublicKey: null })],
  ['con un número en la clave', e => ({ ...e, token: 'otro', wrapPublicKey: 5 })],
  ['con una clave que no es hex', e => ({ ...e, token: 'otro', wrapPublicKey: 'zz' })],
  ['sin la identidad', e => ({ ...e, token: 'otro', identityPublicKey: undefined })],
  ['sin link', e => ({ ...e, token: undefined })],
  ['vacía', () => null],
];

describe.each(casos)('T-421 · con una entrega dañada (%s)', (_caso, danar) => {
  it('el reintento entrega igual la sana', async () => {
    const { invite, clave } = await pendienteCon(danar);
    const antes = relayMock.__buzones.size;
    await reintentarEntregas(deviceId());
    // El del grupo, como mucho: el de la invitación ya existía por el pedido.
    expect(relayMock.__buzones.size - antes).toBeLessThanOrEqual(1);
    expect(listarEntregas().map(e => e.enviada)).toEqual([true]);
    expect(await betoLee(invite)).toBe(clave);
  });

  it('leer el buzón de nuevo entrega igual la sana', async () => {
    const { invite, clave } = await pendienteCon(danar);
    await processInvite(invite, deviceId());
    expect(await betoLee(invite)).toBe(clave);
  });

  it('no queda gastando envíos ni lecturas en cada vuelta', async () => {
    await pendienteCon(danar);
    await reintentarEntregas(deviceId());
    const total = () => [...relayMock.__buzones.values()].flat().length;
    const antes = total();
    const lecturas = relayMock.__estado.leidos.length;
    for (let i = 0; i < 3; i++) await reintentarEntregas(deviceId());
    expect([total() - antes, relayMock.__estado.leidos.length - lecturas]).toEqual([0, 0]);
  });

  it('quien vuelve con un link nuevo desde el mismo teléfono entra', async () => {
    const { invite, clave } = await pendienteCon(danar);
    const nuevo = createInvite('g1', 'Viaje', invite.inviterFingerprint);
    saveInvite(nuevo);
    usar('beto', BETO);
    await publishClaim(nuevo, 'dev-beto');
    usar('ana', ANA);
    await processInvite(nuevo, deviceId());
    expect(await betoLee(nuevo)).toBe(clave);
  });
});

it.each([['un objeto', {}], ['null', null], ['un texto', 'x']])(
  'T-421 · si lo guardado no es una lista (%s), la entrega sale igual', async (_caso, guardado) => {
    const { invite, clave } = await pendienteCon(() => null);
    enDisco(guardado);
    await processInvite(invite, deviceId());
    expect(await betoLee(invite)).toBe(clave);
  });
