/**
 * T-352: el aviso de «no pudimos borrar la cuenta» sale cuando ya puede haber
 * otra persona usando el teléfono, así que no puede hablarle como si fuera suya.
 */
import { Alert, AppState } from 'react-native';
import es from '@/src/i18n/locales/es.json';
import en from '@/src/i18n/locales/en.json';
import pt from '@/src/i18n/locales/pt.json';
import { resumePendingDeletion } from '../deleteAccount';
import { iniciarReintentoDeBorrado } from '../reintentoDeBorrado';
import i18n from '@/src/i18n';

jest.mock('../deleteAccount', () => ({ resumePendingDeletion: jest.fn() }));

it.each([
  ['es', es, /que se eliminó desde este teléfono/, /tu cuenta/i],
  ['en', en, /deleted from this phone/, /your account|your mailbox account/i],
  ['pt', pt, /apagada neste telefone/, /sua conta/i],
])('%s: habla de la cuenta borrada en este teléfono, no de la de quien lee', (_l, textos, dice, noDice) => {
  expect(textos.account_delete.abandonado).toMatch(dice);
  expect(textos.account_delete.abandonado).not.toMatch(noDice);
});

it('y el título tampoco le habla a quien lee', async () => {
  const alerta = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: () => {} } as never);
  (resumePendingDeletion as jest.Mock).mockResolvedValueOnce({ aviso: 'abandonado' });
  const baja = iniciarReintentoDeBorrado();
  await Promise.resolve(); await Promise.resolve();
  expect(alerta).toHaveBeenCalledWith(i18n.t('account_delete.row'), i18n.t('account_delete.abandonado'));
  baja();
});
