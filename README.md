# HushSplit

App móvil para dividir gastos (Expo / React Native) **sin backend de negocio**: todo se calcula en el teléfono. Los miembros de un grupo se sincronizan a través de un buzón en Supabase que sólo guarda sobres cifrados de punta a punta y no puede abrirlos.

## Qué hace

Grupos con una moneda, gastos con varios pagadores, deudas por par, saldar, gastos recurrentes, presupuesto personal, invitación por QR o link, respaldo y exportación a CSV, en español, inglés y portugués. La lista completa, y lo que **no** hace, está en [docs/FEATURES.md](docs/FEATURES.md).

## Cómo correrla

Usa módulos nativos, así que necesita un *development build*: Expo Go no alcanza.

```bash
npm install
npm run ios       # o: npm run android  (compila e instala el build)
npm start         # servidor de desarrollo
```

La configuración va en un `.env` local que no se versiona:

| Variable | Para qué |
|---|---|
| `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY` | el buzón de sincronización (sin ellas la app queda local) |
| `EXPO_PUBLIC_GOOGLE_CLIENT_ID_WEB`, `EXPO_PUBLIC_GOOGLE_CLIENT_ID_IOS` | ingreso con Google |
| `EXPO_PUBLIC_TURNSTILE_SITEKEY`, `EXPO_PUBLIC_TURNSTILE_HOSTNAME` | CAPTCHA de la sesión anónima |

Android necesita además un `google-services.json` propio en la raíz (avisos push), que tampoco se versiona. El esquema del servidor está en `supabase/`.

## Comprobaciones

```bash
npm run lint
npx tsc --noEmit
npm test
```

## Estructura

| Carpeta | Qué hay |
|---|---|
| `app/` | rutas (Expo Router) |
| `src/screens/` | lógica y componentes de cada pantalla |
| `src/components/` | componentes reutilizables |
| `src/store/` | estado (Zustand) y persistencia (MMKV) |
| `src/algorithms/` | reparto, deudas, recurrentes |
| `src/services/` | backup, CSV, push, borrado de cuenta, cotizaciones |
| `src/sync/` | sincronización cifrada ([mapa](src/sync/README.md)) |

## Documentación

- [Arquitectura](docs/ARCHITECTURE.md)
- [Funciones](docs/FEATURES.md)
- [Algoritmos](docs/ALGORITHMS.md)
