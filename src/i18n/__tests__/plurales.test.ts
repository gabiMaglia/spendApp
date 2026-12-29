import i18next from 'i18next';
import en from '../locales/en.json';
import es from '../locales/es.json';
import pt from '../locales/pt.json';

/** T-321 (EXP-9): con uno, en singular. */

const i18n = i18next.createInstance();
void i18n.init({
  resources: { es: { translation: es }, en: { translation: en }, pt: { translation: pt } },
  lng: 'es', interpolation: { escapeValue: false }, compatibilityJSON: 'v4',
});

const casos: [string, string, string, string][] = [
  ['groups.members_count', 'es', '1 miembro', '2 miembros'],
  ['groups.members_count', 'en', '1 member', '2 members'],
  ['groups.members_count', 'pt', '1 membro', '2 membros'],
  ['expense.phrase_each', 'es', '$ 10 · 1 persona', '$ 10 cada uno · 2 personas'],
  ['expense.phrase_each', 'en', '$ 10 · 1 person', '$ 10 each · 2 people'],
  ['expense.phrase_each', 'pt', '$ 10 · 1 pessoa', '$ 10 cada · 2 pessoas'],
  ['expense.phrase_between', 'es', 'Para 1 persona', 'Entre 2 personas'],
  ['expense.phrase_between', 'en', 'For 1 person', 'Split between 2 people'],
  ['expense.phrase_between', 'pt', 'Para 1 pessoa', 'Entre 2 pessoas'],
  ['settle.people_count', 'es', '1 persona', '2 personas'],
  ['settle.people_count', 'en', '1 person', '2 people'],
  ['settle.people_count', 'pt', '1 pessoa', '2 pessoas'],
  ['settle.settle_all_sub', 'es', '1 persona · $ 10', '2 personas · $ 10'],
  ['settle.settle_all_sub', 'en', '1 person · $ 10', '2 people · $ 10'],
  ['settle.settle_all_sub', 'pt', '1 pessoa · $ 10', '2 pessoas · $ 10'],
];

it.each(casos)('%s en %s', (clave, lng, uno, dos) => {
  const t = (count: number) => i18n.t(clave, { lng, count, amount: '$ 10' });
  expect(t(1)).toBe(uno);
  expect(t(2)).toBe(dos);
});

it.each([
  ['es', '(1 gasto)'], ['en', '(1 expense)'], ['pt', '(1 despesa)'],
])('el aviso de traspaso con un solo gasto, en %s', (lng, fragmento) => {
  expect(i18n.t('groups.traspaso_confirm_body', { lng, count: 1 })).toContain(fragmento);
});

/** T-207: los dos textos se llaman parecido, y uno terminó en el lugar del otro. */
it.each([
  ['es', 'Se elimina «Casa»', 'a esta persona', 'a estas personas'],
  ['en', '“Casa” will be deleted', 'this person', 'these people'],
  ['pt', '“Casa” será excluído', 'esta pessoa', 'estas pessoas'],
])('eliminar un grupo y borrar la cuenta dicen cada uno lo suyo, en %s', (lng, grupo, uno, dos) => {
  expect(i18n.t('group_detail.delete_body', { lng, name: 'Casa' })).toContain(grupo);
  expect(i18n.t('contact.unverified.delete_body', { lng, count: 1 })).toContain(uno);
  expect(i18n.t('contact.unverified.delete_body', { lng, count: 2 })).toContain(dos);
});
