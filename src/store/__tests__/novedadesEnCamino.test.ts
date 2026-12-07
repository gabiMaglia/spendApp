import { useNovedadesEnCamino, TOPE_BUSQUEDA_MS } from '../novedadesEnCamino';
import { avisarLectura, registrarRelectura, __resetLecturaTerminada } from '@/src/sync/motor/lecturaTerminada';

const estado = () => useNovedadesEnCamino.getState().estado;
const store = () => useNovedadesEnCamino.getState();

beforeEach(() => {
  jest.useFakeTimers();
  store().reiniciar();
  __resetLecturaTerminada();
});
afterEach(() => { jest.useRealTimers(); });

describe('novedades en camino (T-309)', () => {
  it('arranca quieto', () => {
    expect(estado()).toBe('idle');
  });

  it('el tap en una push pasa a buscando y pide la animación', () => {
    store().iniciarPorPush();
    expect(estado()).toBe('buscando');
    expect(store().animando).toBe(true);
  });

  it('la primera lectura ok posterior lo apaga', () => {
    store().iniciarPorPush();
    avisarLectura(true);
    expect(estado()).toBe('idle');
  });

  it('una lectura fallida lo pasa a error', () => {
    store().iniciarPorPush();
    avisarLectura(false);
    expect(estado()).toBe('error');
  });

  it('a los 15 s sin lectura pasa a error', () => {
    store().iniciarPorPush();
    jest.advanceTimersByTime(TOPE_BUSQUEDA_MS - 1);
    expect(estado()).toBe('buscando');
    jest.advanceTimersByTime(1);
    expect(estado()).toBe('error');
  });

  it('una lectura ok antes del tope cancela el tope', () => {
    store().iniciarPorPush();
    avisarLectura(true);
    jest.advanceTimersByTime(TOPE_BUSQUEDA_MS * 2);
    expect(estado()).toBe('idle');
  });

  it('sin tap, una lectura fallida no enciende nada', () => {
    avisarLectura(false);
    expect(estado()).toBe('idle');
  });

  it('en error, reintentar vuelve a buscando sin animación grande y relee', () => {
    const releer = jest.fn();
    registrarRelectura(releer);
    store().iniciarPorPush();
    avisarLectura(false);
    store().reintentar();
    expect(estado()).toBe('buscando');
    expect(store().animando).toBe(false);
    expect(releer).toHaveBeenCalledTimes(1);
  });

  it('un reintento que vuelve a fallar queda en error', () => {
    registrarRelectura(jest.fn());
    store().iniciarPorPush();
    avisarLectura(false);
    store().reintentar();
    avisarLectura(false);
    expect(estado()).toBe('error');
  });

  it('un poll ok posterior limpia el error', () => {
    store().iniciarPorPush();
    avisarLectura(false);
    avisarLectura(true);
    expect(estado()).toBe('idle');
  });

  it('si ya hubo una lectura ok recién terminada, el tap la toma', () => {
    avisarLectura(true);
    store().iniciarPorPush();
    expect(estado()).toBe('idle');
    expect(store().animando).toBe(true); // la animación igual corre su mínimo
  });

  it('terminarAnimacion apaga sólo la animación', () => {
    store().iniciarPorPush();
    store().terminarAnimacion();
    expect(store().animando).toBe(false);
    expect(estado()).toBe('buscando');
  });
});
