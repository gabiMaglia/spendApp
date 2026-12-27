/**
 * T-338: cuándo se reescribe el perfil viejo, y que dos aparatos de la misma
 * cuenta no se pisen sin fin ni deshagan un borrado.
 */
import {
  reiniciarTelefonos, mockAgenda, INVITADO, GOOGLE, tomar, clonarAparato, enlazar, publicar, comoLoVeAna, invitadoAdentro, cortarLecturaTras,
  type Aparato,
} from '@/src/test-utils/telefonosDeInvitado';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { applyDelta } from '@/src/sync/adaptadores/hushsplit/applyDelta';
import { rehydrateForActiveUser } from '@/src/store/session';
import { useAuthStore } from '@/src/store/authStore';
import { useUserStore } from '@/src/store/userStore';
import { useGroupStore } from '@/src/store/groupStore';
import { actualizarMiPerfil } from '@/src/store/miPerfil';
import { ponerNombreAMisPerfilesViejos, revisarMisPerfilesViejos } from '@/src/store/misPerfilesViejos';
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
  await drainNow('grupo-1');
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

/** Como quedó en la 1.0.9: enlazado, el perfil viejo como invitado, y sin haber releído. */
function volverA109(name = 'Invitado'): void {
  ponerEnElViejo({ name });
  const gk = createSecureStorage('groupkeys');
  for (const k of gk.getAllKeys()) if (k.startsWith('cursor::v2::') || k.startsWith('releyendo::')) gk.delete(k);
  createSecureStorage('auth').delete(`perfiles_viejos_v1::u:${useAuthStore.getState().currentUser!.id}`);
}

async function abrir(): Promise<number> {
  rehydrateForActiveUser();
  return publicarLoProgramado();
}

/** Lee el buzón como el motor y publica lo que eso haya programado. */
async function leerElBuzon(): Promise<number> {
  await drainNow('grupo-1');
  return publicarLoProgramado();
}

describe('un aparato sin actualizar no deshace «Cuenta borrada» (B-2)', () => {
  it.each([
    ['sin haber bajado la baja', false],
    ['habiéndola bajado ya la 1.0.9', true],
  ])('%s', async (_n, laBajo) => {
    await enlazadoYPublicado();
    clonarAparato();
    tomar('inv2');
    volverA109();
    tomar('inv');
    const cuando = Date.now() + 1000;
    const baja = { name: 'Cuenta borrada', deletedAt: cuando, updatedAt: cuando };
    ponerEnElViejo(baja);
    await publicar('grupo-1');
    mockAgenda.clear();
    await turno('ana');
    tomar('inv2');
    // La 1.0.9 descarta el perfil propio y avanza SU cursor, que ya no se usa.
    if (laBajo) createSecureStorage('groupkeys').set('cursor::un-topic', '999');

    expect(await abrir()).toBe(0);
    expect(await leerElBuzon()).toBe(0);
    actualizarMiPerfil({ name: 'Roberto' });
    expect(await publicarLoProgramado()).toBe(0);
    await turno('ana');
    tomar('ana');
    expect(useUserStore.getState().getUserById(INVITADO.id)!.deletedAt).toBe(cuando);
  });
});

describe('quien ya venía enlazado se arregla al leer el buzón, una sola vez (T-338)', () => {
  it.each(['Invitado', 'Guest', 'Convidado'])('desde «%s»: no al abrir, sí al terminar de leer', async name => {
    await enlazadoYPublicado();
    volverA109(name);
    expect(await abrir()).toBe(0);
    expect(perfilViejo().name).toBe(name);
    expect(await leerElBuzon()).toBe(1);
    expect(perfilViejo().name).toBe('Beto');
    expect(comoLoVeAna(INVITADO.id)).toBe('Invitado');
    await turno('ana');
    expect(comoLoVeAna(INVITADO.id)).toBe('Beto');
  });

  it('leer un grupo donde el perfil viejo no está no lo toca', async () => {
    await enlazadoYPublicado();
    volverA109();
    useGroupStore.getState().addGroup({
      ...useGroupStore.getState().getById('grupo-1')!, id: 'grupo-2',
      memberIds: ['otra-persona'], miembros: { 'otra-persona': { estado: 'in', at: 1 } },
    });
    revisarMisPerfilesViejos('grupo-2');
    expect(perfilViejo().name).toBe('Invitado');
    revisarMisPerfilesViejos('grupo-1');
    expect(perfilViejo().name).toBe('Beto');
  });

  it('la segunda lectura del mismo grupo ya no reescribe', async () => {
    await enlazadoYPublicado();
    await leerElBuzon();
    ponerEnElViejo({ name: 'Invitado' });
    expect(await leerElBuzon()).toBe(0);
    expect(perfilViejo().name).toBe('Invitado');
  });

  it('el nombre nuevo que puso el otro aparato no se pisa con el viejo de la cuenta (O-7)', async () => {
    await enlazadoYPublicado();
    clonarAparato();
    tomar('inv2');
    volverA109();
    tomar('inv');
    actualizarMiPerfil({ name: 'Roberto' });
    await publicarLoProgramado();
    await turno('ana');
    tomar('inv2');
    expect(useAuthStore.getState().currentUser!.name).toBe('Beto');
    await abrir();
    expect(await leerElBuzon()).toBe(0);
    await turno('ana');
    expect(comoLoVeAna(INVITADO.id)).toBe('Roberto');
  });

  it('una lectura cortada a la mitad no reescribe ni gasta la vez (O-6)', async () => {
    await enlazadoYPublicado();
    volverA109();
    cortarLecturaTras(1);
    expect(await leerElBuzon()).toBe(0);
    expect(perfilViejo().name).toBe('Invitado');
    cortarLecturaTras(null);
    expect(await leerElBuzon()).toBe(1);
    expect(perfilViejo().name).toBe('Beto');
  });

  it('un nombre elegido por la persona no se pisa solo, pero sí al renombrarse', async () => {
    await enlazadoYPublicado();
    volverA109('Tito');
    await leerElBuzon();
    actualizarMiPerfil({ avatar: 'data:image/jpeg;base64,AAAA' });
    expect(perfilViejo().name).toBe('Tito');
    expect(mockAgenda.size).toBe(0);
    actualizarMiPerfil({ name: 'Roberto' });
    expect(perfilViejo().name).toBe('Roberto');
    expect(mockAgenda.size).toBe(1);
  });
});

describe('cuándo no se reescribe (T-338)', () => {
  it('el renombre sella por encima del sello anterior aunque haya quedado adelante', async () => {
    await enlazadoYPublicado();
    const adelante = Date.now() + 120_000;
    ponerEnElViejo({ updatedAt: adelante });
    actualizarMiPerfil({ name: 'Roberto' });
    expect(perfilViejo().updatedAt).toBeGreaterThan(adelante);
  });

  it('con la cuenta propia marcada como borrada no escribe nada', async () => {
    await enlazadoYPublicado();
    ponerEnElViejo({ name: 'Invitado' });
    useAuthStore.getState().setUser({ ...useAuthStore.getState().currentUser!, deletedAt: 5 });
    ponerNombreAMisPerfilesViejos({ renombre: true });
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

  it('vista una baja, no se reescribe nunca más', async () => {
    await enlazadoYPublicado();
    expect(perfilViejo().deletedAt).toBeUndefined();
    recibirDelViejo({ name: 'Cuenta borrada', deletedAt: 5 });
    actualizarMiPerfil({ name: 'Roberto' });
    expect(perfilViejo().name).toBe('Beto');
    expect(mockAgenda.size).toBe(0);
  });

  it('recibir un relleno más nuevo no reescribe por sí solo', async () => {
    await enlazadoYPublicado();
    recibirDelViejo({ name: 'Invitado' });
    expect(perfilViejo().name).toBe('Beto');
    expect(mockAgenda.size).toBe(0);
  });
});
