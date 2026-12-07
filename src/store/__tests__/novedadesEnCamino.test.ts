import { useNovedadesEnCamino, TOPE_BUSQUEDA_MS } from '../novedadesEnCamino';
import { avisarLectura, avisarInicioDeLectura, registrarRelectura, __resetLecturaTerminada } from '@/src/sync/motor/lecturaTerminada';

const estado = () => useNovedadesEnCamino.getState().estado;
const store = () => useNovedadesEnCamino.getState();

const releerMock = jest.fn();

beforeEach(() => {
  releerMock.mockClear();
  jest.useFakeTimers();
  store().reiniciar();
  __resetLecturaTerminada();
  registrarRelectura(releerMock);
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
    releer.mockClear();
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

  it('sin lectura reciente ni en vuelo, el tap pide una relectura', () => {
    store().iniciarPorPush();
    expect(releerMock).toHaveBeenCalledTimes(1);
  });

  it('con la ventana de 3 s vencida pide relectura en vez de tomar la vieja', () => {
    avisarLectura(true);
    jest.advanceTimersByTime(3_001);
    store().iniciarPorPush();
    expect(estado()).toBe('buscando');
    expect(releerMock).toHaveBeenCalledTimes(1);
  });

  it('con una lectura en vuelo espera esa y no pide otra', () => {
    avisarInicioDeLectura();
    store().iniciarPorPush();
    expect(releerMock).not.toHaveBeenCalled();
    avisarLectura(true);
    expect(estado()).toBe('idle');
  });

  it('un tap estando en error relee', () => {
    store().iniciarPorPush();
    avisarLectura(false);
    releerMock.mockClear();
    store().iniciarPorPush();
    expect(estado()).toBe('buscando');
    expect(releerMock).toHaveBeenCalledTimes(1);
  });

  it('un tap estando ya en buscando no duplica relectura ni el tope', () => {
    store().iniciarPorPush();
    releerMock.mockClear();
    jest.advanceTimersByTime(TOPE_BUSQUEDA_MS - 1000);
    store().iniciarPorPush();
    expect(releerMock).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1000);
    expect(estado()).toBe('error'); // el tope original sigue corriendo
  });
});
