import { publishClaim, processInvite, reintentarEntregas } from '../inviteEngine';
import { createInvite, deriveInviteTopic, generateWrapKeypair, type GroupInvite } from '../groupInvite';
import { deviceId } from '@/src/sync/motor/cursor';
import { marcarConTopic } from '@/src/sync/motor/pendingDrain';
import * as aplicar from '@/src/sync/adaptadores/hushsplit/aplicarAcotado';
import { publishToGroup } from '@/src/sync/motor/relaySync';
import { drainGroup } from '@/src/sync/motor/relaySync';
import { saveInvite, listPendingJoins } from '@/src/store/identityStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useAuthStore } from '@/src/store/authStore';
import { guardarEntrega, listarEntregas, type Entrega } from '@/src/store/entregasStore';
import { salirDelGrupo } from '@/src/services/salirDelGrupo';
import { borrarCopiaDeGrupo } from '@/src/services/borrarCopiaDeGrupo';
import { deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { fromHex } from '@/src/sync/nucleo/hexBytes';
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
  __estado: {
    sinRed: boolean; noSeLee: Set<string>; leidos: string[]; alEnviar?: () => void;
    porPagina?: number; corte?: { topic: string; seq: number };
    alPedir?: (topic: string) => Promise<void>;
  };
  __buzones: Map<string, unknown[]>;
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

/** Deja pendientes a mano: Beto ya figura y la clave no salió. */
function pendientes(...grupos: string[]): Entrega[] {
  const { invite } = anaInvita();
  const base = useGroupStore.getState().getById('g1')!;
  const miembros = { ...base.miembros, [BETO.id]: { estado: 'in' as const, at: 2 } };
  useGroupStore.setState({
    groups: [...new Set(['g1', ...grupos])].map(id => ({ ...base, id, memberIds: [ANA.id, BETO.id], miembros })),
  });
  grupos.forEach(id => useGroupKeyStore.getState().ensureKey(id));
  const wrap = generateWrapKeypair().publicKey;
  return grupos.map((groupId, i) => {
    const e = {
      ...invite, groupId, token: `${i}`.repeat(64), userId: BETO.id,
      wrapPublicKey: wrap, identityPublicKey: 'x', enviada: false,
    };
    guardarEntrega(e);
    return e;
  });
}

const buzonDe = (groupId: string) => {
  const r = useGroupKeyStore.getState().getKey(groupId)!;
  return deriveTopic(fromHex(r.key), r.epoch);
};
const enviadas = () => listarEntregas().map(e => e.enviada);

describe('T-356 · cada vuelta del reintento', () => {
  it('un grupo que no se puede leer no frena a los otros y no recibe nada', async () => {
    pendientes('g1', 'g2');
    relayMock.__estado.noSeLee.add(await buzonDe('g1'));

    await reintentarEntregas(deviceId());

    expect(enviadas()).toEqual([false, true]);
  });

  it('dos pedidos del mismo grupo: una sola lectura', async () => {
    pendientes('g1', 'g1');
    const buzon = await buzonDe('g1');

    await reintentarEntregas(deviceId());

    expect(enviadas()).toEqual([true, true]);
    expect(relayMock.__estado.leidos.filter(t => t === buzon)).toHaveLength(1);
  });

  it('si cambia la cuenta activa, no sigue con los de la anterior', async () => {
    pendientes('g1', 'g1');
    // La otra cuenta del teléfono también está en el grupo: nada más la frena.
    const g = delGrupo();
    cambiar({
      memberIds: [...g.memberIds, 'u-otra-9'],
      miembros: { ...g.miembros, 'u-otra-9': { estado: 'in', at: 2 } },
    });
    const primera = await deriveInviteTopic('0'.repeat(64));
    const segunda = await deriveInviteTopic('1'.repeat(64));
    relayMock.__estado.alEnviar = () => {
      if (relayMock.__buzones.has(primera)) useAuthStore.setState({ currentUser: { ...ANA, id: 'u-otra-9' } });
    };

    await reintentarEntregas(deviceId());

    expect(relayMock.__buzones.get(segunda) ?? []).toHaveLength(0);
  });

  it('pasados 30 días del vencimiento deja de intentar', async () => {
    const [e] = pendientes('g1');
    jest.spyOn(Date, 'now').mockReturnValue(e!.expiresAt + 31 * 24 * 60 * 60_000);

    await reintentarEntregas(deviceId());

    expect(enviadas()).toEqual([false]);
  });
});

describe('T-356 · pedidos viejos del mismo grupo', () => {
  async function otroLink(primero: GroupInvite): Promise<GroupInvite> {
    usar('ana', ANA);
    const otro = createInvite('g1', 'Viaje', primero.inviterFingerprint);
    saveInvite(otro);
    return otro;
  }
  const esperando = () => listPendingJoins().filter(i => i.groupId === 'g1');

  it('al adoptar la clave no queda ninguno', async () => {
    const { invite } = anaInvita();
    const otro = await otroLink(invite);
    usar('beto', BETO);
    await publishClaim(invite, 'dev-beto');
    await publishClaim(otro, 'dev-beto');
    usar('ana', ANA);
    await processInvite(otro, deviceId());
    usar('beto', BETO);

    await processInvite(otro, 'dev-beto');

    expect(esperando()).toEqual([]);
  });

  it('salir los descarta, y un link nuevo posterior vuelve a entrar', async () => {
    const { invite, clave } = anaInvita();
    usar('beto', BETO);
    await publishClaim(invite, 'dev-beto');
    usar('ana', ANA);
    await processInvite(invite, deviceId());
    usar('beto', BETO);
    await processInvite(invite, 'dev-beto');
    await drainGroup('g1', BETO.id, 'dev-beto', 0);
    const viejo = await otroLink(invite);
    usar('beto', BETO);
    await publishClaim(viejo, 'dev-beto');

    await salirDelGrupo('g1', BETO.id);

    expect(esperando()).toEqual([]);
    const reloj = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 5_000);
    const nuevo = await otroLink(invite);
    usar('ana', ANA);
    useGroupStore.getState().leaveGroup('g1', BETO.id);
    reloj.mockReturnValue(Date.now() + 5_000);
    const ultimo = await otroLink(nuevo);
    usar('beto', BETO);
    await publishClaim(ultimo, 'dev-beto');
    expect(esperando()).toHaveLength(1);
    usar('ana', ANA);
    await processInvite(ultimo, deviceId());
    expect(await betoLee(ultimo)).toBe(clave);
  });
});

describe('T-356 · con T-360: borrar la copia no descarta pedidos', () => {
  it('el pedido de un link nuevo sobrevive a borrarCopiaDeGrupo (llegada de una clave reenviada)', async () => {
    const { invite } = anaInvita();
    usar('beto', BETO);
    await publishClaim(invite, 'dev-beto');

    borrarCopiaDeGrupo('g1');

    expect(listPendingJoins().map(i => i.token)).toEqual([invite.token]);
  });
});

describe('T-356 · una lectura a medias no alcanza para entregar', () => {
  /** Desde otro teléfono salen dos estados: un renombrado y, después, la expulsión. */
  async function expulsadoEnLaSegundaPagina(): Promise<{ invite: GroupInvite; topic: string; corte: number }> {
    const { invite } = await altaSinEntrega();
    const antes = useGroupStore.getState().groups;
    const topic = await buzonDe('g1');
    cambiar({ name: 'Viaje al sur', updatedAt: Date.now() + 1 });
    expect((await publishToGroup('g1', ANA.id, 'dev-otro')).ok).toBe(true);
    const corte = Math.max(...(relayMock.__buzones.get(topic) as { seq: number }[]).map(e => e.seq));
    useGroupStore.getState().leaveGroup('g1', BETO.id);
    expect((await publishToGroup('g1', ANA.id, 'dev-otro')).ok).toBe(true);
    useGroupStore.setState({ groups: antes });
    return { invite, topic, corte };
  }

  it('la expulsión quedó en una página que falló: no sale nada', async () => {
    const { invite, topic, corte } = await expulsadoEnLaSegundaPagina();
    relayMock.__estado.corte = { topic, seq: corte };

    await reintentarEntregas(deviceId());

    expect(listarEntregas().map(e => e.enviada)).toEqual([false]);
    expect(await betoLee(invite)).toBeUndefined();
  });

  it('una porción que falla al aplicar: no sale nada', async () => {
    const { invite } = await expulsadoEnLaSegundaPagina();
    const falla = jest.spyOn(aplicar, 'aplicarDeltaAcotado').mockRejectedValueOnce(new Error('disco'));

    await reintentarEntregas(deviceId());

    expect(falla).toHaveBeenCalled();
    expect(listarEntregas().map(e => e.enviada)).toEqual([false]);
    falla.mockRestore();
    expect(await betoLee(invite)).toBeUndefined();
  });

  it('el grupo se volvió a marcar sin leer mientras bajaba (respaldo restaurado): no sale nada', async () => {
    const { invite } = await altaSinEntrega();
    const topic = await buzonDe('g1');
    relayMock.__estado.alPedir = async t => {
      if (t !== topic) return;
      // El respaldo es anterior al alta de Beto: con él a la vista no se decide nada.
      const g = delGrupo();
      cambiar({ memberIds: [ANA.id], miembros: { [ANA.id]: g.miembros![ANA.id]! } });
      await marcarConTopic(['g1']);
    };

    await reintentarEntregas(deviceId());

    relayMock.__estado.alPedir = undefined;
    expect(listarEntregas().map(e => e.enviada)).toEqual([false]);
    expect(await betoLee(invite)).toBeUndefined();
  });

  it('un buzón de varias páginas que se lee entero entrega en la primera vuelta', async () => {
    const { invite, clave } = await altaSinEntrega();
    const antes = useGroupStore.getState().groups;
    cambiar({ name: 'Viaje al sur', updatedAt: Date.now() + 1 });
    expect((await publishToGroup('g1', ANA.id, 'dev-otro')).ok).toBe(true);
    useGroupStore.setState({ groups: antes });
    relayMock.__estado.porPagina = 1;
    const topic = await buzonDe('g1');

    await reintentarEntregas(deviceId());

    expect(relayMock.__estado.leidos.filter(t => t === topic).length).toBeGreaterThan(1);
    expect(await betoLee(invite)).toBe(clave);
  });
});
