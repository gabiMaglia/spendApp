// Pegamento con Deno: lo único que toca APIs de la plataforma. Sin lógica.
// Excluido de tsc (tsconfig raíz) porque usa specifiers de Deno.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { createExpoClient } from './expoClient.ts';
import type { Deps, Out, Req } from './handlers.ts';
import { createPushDb } from './pushDb.ts';
import { secretsEqual } from './pushLogic.ts';

const EXPO_URL_POR_DEFECTO = 'https://exp.host/--/api/v2/push';

export function buildDeps(): Deps {
  const env = (k: string) => Deno.env.get(k) ?? '';
  const client = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return {
    secret: env('PUSH_HOOK_SECRET'),
    db: createPushDb(client),
    expo: createExpoClient({
      fetch: fetch as never,
      // PUSH_EXPO_BASE_URL sólo existe para el ensayo local con un Expo falso.
      baseUrl: (env('PUSH_EXPO_BASE_URL') || EXPO_URL_POR_DEFECTO).replace(/\/$/, ''),
      accessToken: env('EXPO_ACCESS_TOKEN') || undefined,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    }),
  };
}

export function serve(handler: (req: Req, deps: Deps) => Promise<Out>) {
  const deps = buildDeps();
  Deno.serve(async (request: Request) => {
    const secret = request.headers.get('x-push-secret');
    // Autentica antes de parsear: un cuerpo ajeno no gasta CPU ni memoria.
    let body: unknown = null;
    if (secretsEqual(secret, deps.secret)) {
      try {
        body = await request.json();
      } catch {
        // cuerpo vacío o ajeno: el handler lo trata como «sin seq»
      }
    }
    const out = await handler({ method: request.method, secret, body }, deps);
    // Responde ya (pg_net corta a los 5 s) y termina el envío en segundo plano.
    if (out.work) {
      // deno-lint-ignore no-explicit-any
      const rt = (globalThis as any).EdgeRuntime;
      if (rt?.waitUntil) rt.waitUntil(out.work);
      else await out.work;
    }
    return new Response(null, { status: out.status });
  });
}
