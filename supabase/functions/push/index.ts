// Edge Function `push` (T-298 · ADR-018). Timbre sin contenido: el trigger de
// la base manda {"seq":N} + `x-push-secret`; acá se consume el seq una vez y se
// avisa a los tokens del topic. No lee sobres ni dice qué pasó.
//
// RUNBOOK DEL PO (una vez; nunca pegar valores en chats ni commits)
//  1. Expo: robot user + access token con Enhanced Security activado.
//  2. Secretos de la función (desde el repo, con el proyecto linkeado):
//       npx supabase@2 secrets set PUSH_HOOK_SECRET=<aleatorio largo> EXPO_ACCESS_TOKEN=<token Expo>
//     (SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY los inyecta la plataforma.)
//  3. Deploy (sin JWT: el trigger no manda uno; la auth es x-push-secret):
//       npx supabase@2 functions deploy push --no-verify-jwt
//       npx supabase@2 functions deploy push-receipts --no-verify-jwt
//  4. En el SQL editor, el MISMO valor de PUSH_HOOK_SECRET y la URL de push
//     (termina en /push; push-receipts se deriva de ahí):
//       select vault.create_secret('https://<ref>.supabase.co/functions/v1/push', 'push_hook_url');
//       select vault.create_secret('<mismo PUSH_HOOK_SECRET>', 'push_hook_secret');
//  5. Salud: select count(*) from net._http_response
//       where created > now() - interval '1 hour' and status_code <> 204;   -- 0
//     (401 = secreto distinto entre Vault y la función.)
import { handlePush } from '../_shared/handlers.ts';
import { serve } from '../_shared/runtime.ts';

serve(handlePush);
