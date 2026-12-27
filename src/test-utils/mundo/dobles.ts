/** Los dobles de la simulación, para `jest.mock(modulo, () => require(...))`. */
export const relaySession = {
  ensureRelaySession: async () => 'identity', haySesionEnCurso: () => false,
  reabrirSesionAnonima: () => {}, bindAuthRefreshToAppState: () => () => {}, haySesionAnonimaValida: async () => true,
};

export const notifications = () => {
  const hechas: Record<string, jest.Mock> = {};
  return new Proxy({ __esModule: true } as Record<string, unknown>, {
    get: (t, k: string) => (k in t ? t[k] : (hechas[k] ??= jest.fn(async () => {}))),
  });
};

/** La cola sin ritmo: cada trabajo corre ya y `esperarCola` lo espera. */
export const relayQueue = {
  encolar: (t: { ejecutar: () => Promise<unknown> }) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('./gente') as { jobs: Promise<unknown>[] }).jobs.push(t.ejecutar());
  },
  vaciarCola: () => {},
};
