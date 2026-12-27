/**
 * T-352: una corrida de la purga colgada más de dos minutos, que vuelve cuando
 * otra ya la reemplazó, no publica el estado final de nuevo.
 */
import { purgar } from '../deleteAccountRed';
import { writeJournal, readJournal, clearJournal, type DeleteJournal } from '@/src/store/deleteJournal';

let mockSoltar: () => void = () => {};
let mockColgar = '';
const mockPublicados: string[] = [];
const mockColgado = async (paso: string) => {
  if (mockColgar !== paso) return;
  mockColgar = '';
  await new Promise<void>(r => { mockSoltar = r; });
};
jest.mock('@/src/sync/adaptadores/supabase/relay', () => ({
  deleteMyEnvelopes: jest.fn(async () => { await mockColgado('purga'); return { ok: true, deleted: 1 }; }),
  sendEnvelope: jest.fn(async (_t: string, sobre: string) => {
    mockPublicados.push(sobre);
    await mockColgado('envio');
    return { ok: true, seq: 1 };
  }),
}));
jest.mock('@/src/sync/motor/relayEngine', () => ({ olvidarCursor: jest.fn() }));

const DOS_MIN = 2 * 60_000 + 1;
let ahora = 1_000_000;

beforeEach(() => {
  clearJournal();
  mockPublicados.length = 0;
  jest.spyOn(Date, 'now').mockImplementation(() => ahora);
});
afterEach(() => jest.restoreAllMocks());

const diario = (startedAt: number): DeleteJournal => ({
  accountId: 'u1', pendientes: ['t'], finales: { t: ['uno', 'dos'] }, purgados: 0, ultimaCuenta: false, startedAt,
});

it.each(['purga', 'envio'])('colgada en la %s: al volver no manda nada más ni pisa el diario', async paso => {
  writeJournal(diario(ahora));
  mockColgar = paso;
  const vieja = purgar(readJournal()!);
  for (let i = 0; i < 20; i++) await Promise.resolve();
  ahora += DOS_MIN;

  await purgar(readJournal()!);
  const trasLaNueva = [...mockPublicados];
  mockSoltar();
  await vieja;

  expect(mockPublicados).toEqual(trasLaNueva);
  expect(trasLaNueva.filter(s => s === 'dos')).toHaveLength(1);
  expect(readJournal()!.pendientes).toEqual([]);
  expect(readJournal()!.purgados).toBe(1);
});
