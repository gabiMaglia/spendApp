/**
 * Membresía al azar con cuatro teléfonos (adaptado de la auditoría 2026-12-26):
 * contacto, link, salir, expulsar y cierres en cualquier orden. Al final, quien
 * figura en el grupo lo ve entero y quien no figura no recibe nada nuevo.
 */
import { M, vaciarBuzon } from '@/src/test-utils/mundo/buzon';
import { borrarMundo, kill } from '@/src/test-utils/mundo/telefonos';
import {
  en, ID, G, grupo, miembro, gastos, crearGrupo, contactos, gasto, sumarPorContacto, abrir, esperarCola, parar,
} from '@/src/test-utils/mundo/gente';
import { marcarConTopic, estaPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import { salirDelGrupo } from '@/src/services/salirDelGrupo';
import { expulsar } from '@/src/services/expulsarDelGrupo';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { createInvite } from '@/src/sync/invitaciones/groupInvite';
import { saveInvite, ensureIdentity } from '@/src/store/identityStore';
import { publishClaim, processInvite } from '@/src/sync/invitaciones/inviteEngine';
import { drainNow, publishNow } from '@/src/sync/motor/relayEngine';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/adaptadores/supabase/relay', () => require('@/src/test-utils/mundo/buzon').relayMock);
jest.mock('@/src/sync/sesion/relaySession', () => require('@/src/test-utils/mundo/dobles').relaySession);
jest.mock('@/src/services/notifications', () => require('@/src/test-utils/mundo/dobles').notifications());
jest.mock('@/src/sync/motor/relayQueue', () => require('@/src/test-utils/mundo/dobles').relayQueue);

function rng(seed: number) { return () => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) / 32768; }; }
const real = Date.now;
let reloj = 0;

async function correr(seed: number, faults: boolean) {
  borrarMundo(); vaciarBuzon(); const r = rng(seed); M.rnd = rng(seed * 7 + 3);
  reloj = 0;
  const spy = jest.spyOn(Date, 'now').mockImplementation(() => real() + reloj);
  // En la mitad, el estado viejo queda en el buzón, como el de otro aparato.
  M.sinCompactar = seed % 2 === 0;
  crearGrupo(); contactos('A', 'B'); contactos('A', 'C'); en('A'); gasto(); await abrir();
  const traza: string[] = [];
  /** El camino por el que cada quien quedó sumado la última vez, y si pasó por «expulsado». */
  const hist: Record<string, string[]> = { B: [], C: [], D: [] };
  const pick = <X,>(a: X[]) => a[Math.floor(r() * a.length)]!;
  if (faults) { M.sendFail = 0.15; M.sendLost = 0.05; M.fetchFail = 0.1; }
  for (let i = 0; i < 45; i++) {
    const x = pick(['B', 'C', 'D']);
    const op = pick(['contacto', 'link', 'salir', 'expulsar', 'gasto', 'gasto', 'abrirA', 'abrirX', 'abrirX', 'abrirX', 'releer', ...(faults ? ['kill'] : [])]);
    reloj += 60_000;
    let hecho = false;
    if (op === 'contacto' && x !== 'D') { en('A'); if (!miembro(x)) { await sumarPorContacto(x); hist[x]!.push('contacto'); hecho = true; } }
    if (op === 'link') {
      en('A');
      if (!miembro(x)) {
        const inv = createInvite(G, 'Viaje', ensureIdentity().publicKey); saveInvite(inv);
        en(x);
        if (!miembro(x)) {
          await publishClaim(inv, 'dev_' + ID[x]);
          en('A'); await processInvite(inv, 'dev_' + ID.A); await esperarCola();
          en(x); if ((await processInvite(inv, 'dev_' + ID[x])).length) await drainNow(G); await abrir(false);
          hist[x]!.push('link'); hecho = true;
        }
      }
    }
    if (op === 'salir') { en(x); if (miembro(x)) { await salirDelGrupo(G, ID[x]!); hist[x]!.push('salió'); hecho = true; } }
    if (op === 'expulsar') { en('A'); if (miembro(x) && expulsar(G, ID[x]!) === 'ok') { await publishNow(G); hist[x]!.push('expulsado'); hecho = true; } }
    if (op === 'gasto') { en('A'); gasto(); await publishNow(G); hecho = true; }
    if (op === 'abrirA') { en('A'); await abrir(r() < 0.5); hecho = true; }
    if (op === 'abrirX') { en(x); await abrir(r() < 0.5); hecho = true; }
    // Como al restaurar un respaldo: el grupo queda pendiente de releer entero.
    if (op === 'releer') { en(pick(['A', x])); if (grupo()) { await marcarConTopic([G]); hecho = true; } }
    if (op === 'kill') { en(pick(['A', 'B', 'C', 'D'])); kill(); hecho = true; }
    if (hecho) traza.push(`${i}:${op}:${x}`);
  }
  M.sendFail = M.sendLost = M.fetchFail = 0;
  for (let k = 0; k < 5; k++) { reloj += 7 * 3600e3; for (const u of ['A', 'B', 'C', 'D']) { en(u); await abrir(true); } }
  en('A');
  const enRoster = ['B', 'C', 'D'].filter(miembro);
  const todos = gastos();
  // Gastos posteriores a la salida: se prueban agregando uno ahora.
  const nuevo = gasto(); await publishNow(G);
  const fallas: string[] = [];
  for (let k = 0; k < 2; k++) { reloj += 7 * 3600e3; for (const u of ['B', 'C', 'D', 'A']) { en(u); await abrir(true); } }
  for (const x of ['B', 'C', 'D']) {
    en(x);
    if (enRoster.includes(x) && estaPendienteDeDrenaje(G)) fallas.push(`${x} quedó pendiente de leer y no publica; historia ${hist[x]!.join('>')}`);
    if (enRoster.includes(x)) {
      const falta = [...todos, nuevo].filter(g => !gastos().includes(g));
      if (!miembro(x) || falta.length) fallas.push(`${x} está en el roster pero no lo ve (miembro=${miembro(x)} copia=${!!grupo()} clave=${!!useGroupKeyStore.getState().getKey(G)} faltan ${falta.length}) historia ${hist[x]!.join('>')}`);
    } else if (gastos().includes(nuevo)) fallas.push(`${x} no figura y recibió ${nuevo}; historia ${hist[x]!.join('>')}`);
    else if (miembro(x)) fallas.push(`${x} no figura en A pero su copia lo da adentro; historia ${hist[x]!.join('>')}`);
  }
  parar(); spy.mockRestore();
  return { fallas, traza, hist };
}

// Una semilla por modo para que entre en la suite; `SEEDS=20 npx jest
// membresiaAlAzar` para buscar de verdad.
const N = Number(process.env.SEEDS ?? 1);
it.each([['sin fallos', false], ['con fallos y cierres', true]] as const)('%s', async (_, faults) => {
  const malas: string[] = [];
  for (let s = 1; s <= N; s++) {
    const x = await correr(s, faults);
    if (x.fallas.length) malas.push(`seed ${s}: ${x.fallas.join(' || ')} TRAZA ${x.traza.join(' ')}`);
  }
  expect(malas).toEqual([]);
}, 900_000);
