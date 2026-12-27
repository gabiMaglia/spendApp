/**
 * T-338: quien entró como invitado y después enlazó su cuenta sigue figurando
 * con el id de invitado. Su teléfono tiene que ponerle su nombre a ese perfil.
 */
import {
  reiniciarTelefonos, ANA, INVITADO, GOOGLE, OTRO, ORDENES, tomar, enlazar, anaInvitaAlGrupo, miembrosDeAna, correr, sincronizar, comoLoVeAna, invitadoAdentro,
} from '@/src/test-utils/telefonosDeInvitado';
import { publishClaim } from '@/src/sync/invitaciones/inviteEngine';
import { rehydrateForActiveUser } from '@/src/store/session';
import { useUserStore } from '@/src/store/userStore';
import { actualizarMiPerfil } from '@/src/store/miPerfil';

beforeEach(reiniciarTelefonos);

describe('quien enlaza estando en el grupo', () => {
  it('los demás pasan a ver el nombre de su cuenta', async () => {
    await invitadoAdentro();
    enlazar(GOOGLE);
    await sincronizar();
    expect(comoLoVeAna(INVITADO.id)).toBe('Beto');
    expect(comoLoVeAna(ANA.id)).toBe('Ana');
  });

  it('si después se cambia el nombre, también les llega', async () => {
    await invitadoAdentro();
    enlazar(GOOGLE);
    await sincronizar();
    tomar('inv');
    actualizarMiPerfil({ name: 'Roberto' });
    await sincronizar();
    expect(comoLoVeAna(INVITADO.id)).toBe('Roberto');
  });

  it('quien ya había enlazado con la versión anterior se arregla al abrir la app', async () => {
    await invitadoAdentro();
    enlazar(GOOGLE);
    // Como quedaba antes: el perfil viejo con el nombre de invitado.
    const viejo = useUserStore.getState().getUserById(INVITADO.id)!;
    useUserStore.getState().addOrUpdateUser({ ...viejo, name: 'Invitado' });
    rehydrateForActiveUser();
    await sincronizar();
    expect(comoLoVeAna(INVITADO.id)).toBe('Beto');
  });

  it('abrir la app de nuevo no vuelve a sellar el perfil', async () => {
    await invitadoAdentro();
    enlazar(GOOGLE);
    const antes = useUserStore.getState().getUserById(INVITADO.id)!.updatedAt;
    rehydrateForActiveUser();
    expect(useUserStore.getState().getUserById(INVITADO.id)!.updatedAt).toBe(antes);
  });

  it('entrar a otra cuenta sin sumar no le cambia el nombre al invitado', async () => {
    await invitadoAdentro();
    enlazar(OTRO, false);
    actualizarMiPerfil({ name: 'Carolina' });
    expect(useUserStore.getState().getUserById(INVITADO.id)).toBeUndefined();
  });

  it('el nombre de relleno no pisa al que ya se ve', async () => {
    await invitadoAdentro();
    enlazar(GOOGLE);
    actualizarMiPerfil({ name: 'Usuario' });
    expect(useUserStore.getState().getUserById(INVITADO.id)!.name).toBe('Beto');
  });
});

// Enlaza antes de que el otro lo admita: el perfil que crea quien invita es
// más nuevo que el enlace, y hay que volver a ganarle.
describe('quien enlaza antes de que lo admitan (T-329)', () => {
  it.each(ORDENES)('%s: el otro ve el nombre de la cuenta', async orden => {
    const inv = anaInvitaAlGrupo();
    await correr(orden, () => publishClaim(inv, 'd-inv'));
    await sincronizar();
    for (const id of miembrosDeAna().filter(m => m !== ANA.id)) expect(comoLoVeAna(id)).toBe('Beto');
  });
});
