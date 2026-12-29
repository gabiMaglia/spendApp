import { publishClaim, processInvite, reintentarEntregas } from '../inviteEngine';
import { crearOnInviteNews } from '../suscripciones';
import { deriveInviteTopic, type GroupInvite } from '../groupInvite';
import { deviceId } from '@/src/sync/motor/cursor';
import { savePeer } from '@/src/sync/contactos/contactChannel';
import { ensureIdentity, ensureWrapKeypair } from '@/src/store/identityStore';
import { listarEntregas } from '@/src/store/entregasStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { ANA, BETO, anaInvita, olvidarTelefonos, usar } from '@/src/test-utils/telefonosDeInvitacion';

/**
 * T-416: el servidor avisa cada sobre a todos los que escuchan el buzón,
 * incluido quien lo dejó. La entrega de la clave no puede volver a dispararse
 * con su propio aviso: agotaba la cuota de envíos y frenaba los gastos.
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
  __estado: { sinRed: boolean; alEnviar?: () => void };
  __buzones: Map<string, { sender: string }[]>;
  __reset: () => void;
};

beforeEach(() => {
  relayMock.__reset();
  olvidarTelefonos();
});

/** Corta la prueba si el bucle existe, en vez de colgarla. */
const TOPE = 8;

const entregas = (topic: string) =>
  (relayMock.__buzones.get(topic) ?? []).filter(e => e.sender === deviceId()).length;

/** Ana escucha el buzón de la invitación. `esperarAvisos` termina cuando no queda ninguno en curso. */
function escuchar(invite: GroupInvite, topic: string, demora: 'antes' | 'despues') {
  const avisos: Promise<unknown>[] = [];
  const procesar = crearOnInviteNews(async () => {});
  let vistas = entregas(topic);
  relayMock.__estado.alEnviar = () => {
    const ahora = entregas(topic);
    if (ahora === vistas || ahora >= TOPE) return;
    vistas = ahora;
    // «antes»: el aviso le gana a la respuesta del envío.
    avisos.push(demora === 'antes'
      ? procesar(invite)
      : new Promise(r => setTimeout(r, 0)).then(() => procesar(invite)));
  };
  return async () => { while (avisos.length) await avisos.shift(); };
}

async function betoPide(): Promise<{ invite: GroupInvite; clave: string; topic: string }> {
  const { invite, clave } = anaInvita();
  usar('beto', BETO);
  await publishClaim(invite, 'dev-beto');
  usar('ana', ANA);
  return { invite, clave, topic: await deriveInviteTopic(invite.token) };
}

async function claveQueRecibe(telefono: string, invite: GroupInvite): Promise<string | undefined> {
  usar(telefono, BETO);
  await processInvite(invite, `dev-${telefono}`);
  return useGroupKeyStore.getState().getKey('g1')?.key;
}

describe('T-416 · la clave se entrega una sola vez', () => {
  it.each(['antes', 'despues'] as const)('el aviso propio llega %s que la respuesta', async (demora) => {
    const { invite, clave, topic } = await betoPide();
    const esperarAvisos = escuchar(invite, topic, demora);

    await processInvite(invite, deviceId());
    await esperarAvisos();

    expect(entregas(topic)).toBe(1);
    expect(await claveQueRecibe('beto', invite)).toBe(clave);
  });

  it('reabrir la app y las vueltas del poll no la repiten', async () => {
    const { invite, topic } = await betoPide();

    await processInvite(invite, deviceId());
    await processInvite(invite, deviceId());
    await reintentarEntregas(deviceId());

    expect(entregas(topic)).toBe(1);
  });

  it('si la clave del grupo cambió después, sale una vez más', async () => {
    const { invite, topic } = await betoPide();
    await processInvite(invite, deviceId());
    // Ana tenía una clave falsa y eligió la buena en la tarjeta de conflicto.
    useGroupKeyStore.setState({ keys: [{ groupId: 'g1', key: 'cd'.repeat(32), epoch: 1 }] });

    await processInvite(invite, deviceId());
    await processInvite(invite, deviceId());

    expect(entregas(topic)).toBe(2);
  });

  it('si no salió, el próximo intento la manda', async () => {
    const { invite, clave, topic } = await betoPide();
    relayMock.__estado.sinRed = true;
    await processInvite(invite, deviceId());
    relayMock.__estado.sinRed = false;
    expect(entregas(topic)).toBe(0);

    await processInvite(invite, deviceId());

    expect(entregas(topic)).toBe(1);
    expect(await claveQueRecibe('beto', invite)).toBe(clave);
  });

  it('la misma persona desde dos teléfonos: una para cada uno', async () => {
    const { invite, clave, topic } = await betoPide();
    // El segundo teléfono de Beto, que Ana ya escaneó en persona.
    usar('beto2', BETO);
    const wrapPublicKey = ensureWrapKeypair().publicKey;
    const identityPublicKey = ensureIdentity().publicKey;
    await publishClaim(invite, 'dev-beto2');
    usar('ana', ANA);
    savePeer(BETO.id, { secret: 'ab'.repeat(32), wrapPublicKey, identityPublicKey });
    const esperarAvisos = escuchar(invite, topic, 'despues');

    await processInvite(invite, deviceId());
    await esperarAvisos();

    expect(entregas(topic)).toBe(2);
    expect(listarEntregas().map(e => e.enviada)).toEqual([true, true]);
    expect(await claveQueRecibe('beto', invite)).toBe(clave);
    expect(await claveQueRecibe('beto2', invite)).toBe(clave);
  });
});
