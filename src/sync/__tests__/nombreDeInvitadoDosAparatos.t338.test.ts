/**
 * T-338: cuándo se reescribe el perfil viejo, y que dos aparatos de la misma
 * cuenta no se pisen sin fin ni deshagan un borrado.
 */
import {
  reiniciarTelefonos, mockAgenda, INVITADO, GOOGLE, tomar, clonarAparato, enlazar, publicar, comoLoVeAna, invitadoAdentro,
  type Aparato,
} from '@/src/test-utils/telefonosDeInvitado';
import { drainGroup } from '@/src/sync/motor/relaySync';
import { applyDelta } from '@/src/sync/adaptadores/hushsplit/applyDelta';
import { rehydrateForActiveUser } from '@/src/store/session';
import { useAuthStore } from '@/src/store/authStore';
import { useUserStore } from '@/src/store/userStore';
import { actualizarMiPerfil } from '@/src/store/miPerfil';
import { ponerNombreAMisPerfilesViejos } from '@/src/store/misPerfilesViejos';
import type { User } from '@/src/types/models';

beforeEach(reiniciarTelefonos);

/** Publica lo que el aparato tenga programado y dice cuántas veces publicó. */
async function publicarLoProgramado(): Promise<number> {
  const grupos = [...mockAgenda];
  mockAgenda.clear();
  for (const g of grupos) await publicar(g);
  return grupos.length;
}

/** El aparato baja lo nuevo y publica sólo lo que eso le haya programado. */
async function turno(cual: Aparato): Promise<number> {
  tomar(cual);
  await drainGroup('grupo-1', useAuthStore.getState().currentUser!.id, `d-${cual}`, 0);
  return publicarLoProgramado();
}

async function vueltas(n: number): Promise<number> {
  let publicaciones = 0;
  for (let i = 0; i < n; i++) {
    for (const cual of ['ana', 'inv', 'inv2'] as const) publicaciones += await turno(cual);
  }
  return publicaciones;
}

const perfilViejo = () => useUserStore.getState().getUserById(INVITADO.id)!;
const ponerEnElViejo = (cambios: Partial<User>) =>
  useUserStore.getState().addOrUpdateUser({ ...perfilViejo(), ...cambios });
/** Lo que manda otro aparato sobre el perfil viejo, sin pasar por el buzón. */
const recibirDelViejo = (cambios: Partial<User>) => applyDelta({
  version: 1, deviceId: 'd-ana', groups: [], expenses: [], payments: [],
  users: [{ ...perfilViejo(), updatedAt: perfilViejo().updatedAt + 1000, ...cambios }],
} as never, useAuthStore.getState().currentUser!.id);

async function enlazadoYPublicado(): Promise<void> {
  await invitadoAdentro();
  enlazar(GOOGLE);
  await publicarLoProgramado();
  mockAgenda.clear();
}

/** Dos aparatos de la misma cuenta, cada uno con su nombre de cuenta. */
async function dosAparatos(): Promise<void> {
  await enlazadoYPublicado();
  clonarAparato();
  tomar('inv2');
  useAuthStore.getState().setUser({ ...useAuthStore.getState().currentUser!, name: 'Roberto' });
  rehydrateForActiveUser();
}

describe('dos aparatos de la misma cuenta (T-338)', () => {
  it('si nada cambia no publica nadie, aunque se llamen distinto', async () => {
    await dosAparatos();
    await publicarLoProgramado();
    await vueltas(2);
    expect(await vueltas(4)).toBe(0);
    for (const cual of ['inv', 'inv2'] as const) {
      tomar(cual);
      rehydrateForActiveUser();
      expect(await publicarLoProgramado()).toBe(0);
    }
  });

  it('un cambio de nombre se publica una vez, llega y se detiene', async () => {
    await dosAparatos();
    await publicarLoProgramado();
    await vueltas(2);
    tomar('inv');
    actualizarMiPerfil({ name: 'Beto B.' });
    expect(await publicarLoProgramado()).toBe(1);
    expect(await vueltas(4)).toBe(0);
    expect(comoLoVeAna(INVITADO.id)).toBe('Beto B.');
  });

  it('borrada la cuenta en uno, el otro no le devuelve el nombre', async () => {
    await dosAparatos();
    await publicarLoProgramado();
    await vueltas(2);
    tomar('inv');
    const borrado = { name: 'Cuenta borrada', deletedAt: Date.now() + 1000, updatedAt: Date.now() + 1000 };
    ponerEnElViejo(borrado);
    await publicar('grupo-1');
    mockAgenda.clear();
    expect(await vueltas(3)).toBe(0);
    tomar('inv2');
    rehydrateForActiveUser();
    await publicarLoProgramado();
    await vueltas(1);
    tomar('ana');
    expect(useUserStore.getState().getUserById(INVITADO.id)!.deletedAt).toBe(borrado.deletedAt);
  });
});

describe('cuándo se reescribe el perfil viejo (T-338)', () => {
  it.each(['Invitado', 'Guest', 'Convidado'])('si llega uno más nuevo llamado «%s», lo vuelve a sellar', async name => {
    await enlazadoYPublicado();
    const entrante = perfilViejo().updatedAt + 60_000;
    recibirDelViejo({ name, updatedAt: entrante });
    expect(perfilViejo().name).toBe('Beto');
    expect(perfilViejo().updatedAt).toBeGreaterThan(entrante);
    expect(mockAgenda.size).toBe(1);
  });

  it.each(['Guest', 'Convidado'])('al abrir arregla el que quedó como «%s»', async name => {
    await enlazadoYPublicado();
    ponerEnElViejo({ name });
    rehydrateForActiveUser();
    expect(perfilViejo().name).toBe('Beto');
  });

  it('un nombre elegido por la persona no se pisa solo, pero sí al renombrarse', async () => {
    await enlazadoYPublicado();
    ponerEnElViejo({ name: 'Tito' });
    rehydrateForActiveUser();
    actualizarMiPerfil({ avatar: 'data:image/jpeg;base64,AAAA' });
    expect(perfilViejo().name).toBe('Tito');
    expect(mockAgenda.size).toBe(0);
    actualizarMiPerfil({ name: 'Roberto' });
    expect(perfilViejo().name).toBe('Roberto');
  });

  it('con la cuenta propia marcada como borrada no escribe nada', async () => {
    await enlazadoYPublicado();
    ponerEnElViejo({ name: 'Invitado' });
    useAuthStore.getState().setUser({ ...useAuthStore.getState().currentUser!, deletedAt: 5 });
    ponerNombreAMisPerfilesViejos();
    expect(perfilViejo().name).toBe('Invitado');
    expect(mockAgenda.size).toBe(0);
  });

  it('un perfil viejo dado de baja no se reescribe ni al renombrarse', async () => {
    await enlazadoYPublicado();
    ponerEnElViejo({ name: 'Cuenta borrada', deletedAt: 5 });
    actualizarMiPerfil({ name: 'Roberto' });
    expect(perfilViejo().name).toBe('Cuenta borrada');
    expect(mockAgenda.size).toBe(0);
  });

  it('si llega la baja no reescribe, aunque acá siga como invitado', async () => {
    await enlazadoYPublicado();
    ponerEnElViejo({ name: 'Invitado' });
    expect(perfilViejo().deletedAt).toBeUndefined();
    recibirDelViejo({ name: 'Cuenta borrada', deletedAt: 5 });
    expect(perfilViejo().name).toBe('Invitado');
    expect(mockAgenda.size).toBe(0);
  });
});
