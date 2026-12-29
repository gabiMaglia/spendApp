/**
 * T-432 · Prueba 017 sin Docker, en un Postgres embebido (PGlite). Repite los dos
 * abusos del tope de altas de avisos, deshace y vuelve a aplicar. Lo que imita y
 * lo que no reemplaza: ver `016.pglite.mjs`. Desde una carpeta temporal:
 *   npm i --ignore-scripts @electric-sql/pglite@0.3.16   # Postgres 17, como Supabase
 *   cp <repo>/tools/supabase-int/017.pglite.mjs . && node 017.pglite.mjs <repo>
 */
/* eslint-disable import/no-unresolved -- PGlite se instala aparte, ver arriba */
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readFileSync } from 'fs';
const RAIZ=process.argv[2]??process.cwd();
const lee=f=>readFileSync(`${RAIZ}/supabase/${f}`,'utf8');
const db=new PGlite({extensions:{pgcrypto}});
let mal=0; const ok=(n,c,x='')=>{ if(!c) mal++; console.log(c?'ok  ':'MAL ',n,c?'':JSON.stringify(x)); };
const q=async(s,p)=>(await db.query(s,p)).rows;
await db.exec(`create role anon; create role authenticated; create role service_role;
 create schema extensions; create extension pgcrypto schema extensions;
 create schema auth; create table auth.users(id uuid primary key); create table auth.identities(user_id uuid, provider_id text);
 create function auth.jwt() returns jsonb language sql stable as $$ select nullif(current_setting('request.jwt.claims',true),'')::jsonb $$;
 create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
 grant usage on schema auth, public to anon, authenticated;
 alter default privileges in schema public grant all on tables to anon, authenticated;
 alter default privileges in schema public grant execute on functions to anon, authenticated;
 create schema realtime; create table realtime.messages(extension text, topic text); 
 create function realtime.topic() returns text language sql as $$ select ''::text $$;
 create function realtime.send(jsonb,text,text,boolean) returns void language sql as $$ select $$;
 create schema cron; create table cron.job(jobname text primary key, schedule text, command text);
 create function cron.schedule(text,text,text) returns bigint language sql as $$ insert into cron.job values($1,$2,$3) on conflict(jobname) do update set command=$3; select 1::bigint $$;
 create function cron.unschedule(text) returns boolean language sql as $$ delete from cron.job where jobname=$1; select true $$;
 create schema vault; create table vault.decrypted_secrets(name text, decrypted_secret text);
 create schema net; create publication supabase_realtime;`);
// Lo que PGlite no trae: pg_cron, pg_net, vault. Se reemplazan por los de arriba.
const pega=async f=>{ let s=lee(f).replace(/create extension if not exists (pg_cron|pg_net|pgcrypto);/g,'')
  .replace(/if not exists \(select 1 from pg_extension where extname = '[a-z_]+'\)/g,'if false');
  try{ await db.exec(s);}catch(e){ await db.exec('rollback').catch(()=>{}); throw e; } };
for(const f of ['001_mailbox','002_error_clarity','003_device_keys','004_compaction','005_claves_por_owner','006_payload_limit','007_ttl_cron','008_owner_tag','009_owner_tag_only','010_ckey_compaction','011a_relay_rls_aditiva','011b_relay_rls_corte','012_borrar_mi_cuenta','013a_push_tablas','013b_push_disparo','015_baja_push_sin_sesion','014_buzon_topes']) await pega(f+'.sql');
const falla=async p=>{try{await p;return null}catch(e){return e}};
let n=0;
const uid=()=>`00000000-0000-0000-0000-${String(++n).padStart(12,'0')}`;
const TOKEN='ExponentPushToken[aaaaaaaaaaaaaaaaaaaa]',SECRETO='s'.repeat(64),TOPIC='a'.repeat(64);
/** `zona`: lo que PostgREST hace con el encabezado `Prefer: timezone=`. */
const alta=(u,zona='UTC',role='authenticated')=>falla(db.transaction(async t=>{
  await t.query("select set_config('timezone',$1,true)",[zona]);
  await t.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:u,role})]);
  await t.exec('set local role '+role);
  await t.query('select public.register_push($1,$2,$3,$4)',[SECRETO,TOKEN,[TOPIC],'es']);
}));
const hastaElTope=async(u,zona)=>{let i=0,e=null;for(;i<40;i++) if(e=await alta(u,zona)) break;return{i,e}};
const ZONAS=['UTC','Asia/Kolkata','Asia/Kathmandu'];   // +0:00, +5:30, +5:45
const zonasYPurga=async()=>{const u=uid();let t=0;for(const z of [...ZONAS,...ZONAS]){t+=(await hastaElTope(u,z)).i;await db.exec('select public.purge_push()');}return t};
const soloZonas=async()=>{const u=uid();let t=0;for(const z of ZONAS)t+=(await hastaElTope(u,z)).i;return t};
const estado=async()=>JSON.stringify(await q(`select proname, pg_get_functiondef(oid) d, proacl::text a from pg_proc where proname in ('register_push','unregister_push','purge_push') order by 1`));

// Las cuentas de abajo suponen que no cambia la hora a mitad de camino.
const falta=3600-(Date.now()/1000)%3600; if(falta<90){console.log('espera el cambio de hora');await new Promise(r=>setTimeout(r,(falta+2)*1000));}

const antes=await estado();
let t=await soloZonas(); ok('ANTES de 017: 90 altas en una hora con tres zonas',t===90,t);
t=await zonasYPurga(); ok('ANTES de 017: con la purga, más de 90',t>90,t); console.log('      entraron',t);

const VERIF=/```sql\n([\s\S]*?)```/.exec(lee('017_instructivo.md'))[1];
ok('ANTES de 017: la verificación da false',(await q(VERIF))[0].avisos_en_utc===false);
const filas=JSON.stringify(await q('select * from public.push_tokens'));
await pega('017_push_zona_horaria.sql'); await pega('017_push_zona_horaria.sql');
let v=await q(VERIF); ok('aplicada dos veces: verificación en true',v.length===1&&v[0].avisos_en_utc&&v[0].permisos_bien,v);
ok('no toca las altas que ya había',JSON.stringify(await q('select * from public.push_tokens'))===filas);
t=await soloZonas(); ok('tres zonas, un solo tope de 30',t===30,t);
t=await zonasYPurga(); ok('ni la purga lo reinicia',t===30,t);
for(const z of ['Pacific/Kiritimati','Etc/GMT+12','Asia/Kolkata']) await db.exec(`set timezone='${z}'; select public.purge_push(); reset timezone`);
t=await hastaElTope(`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`); ok('  ni corrida desde otra zona',t.i===0,t.i);
ok('  con el mismo error de siempre',t.e?.code==='22023'&&/demasiadas altas/.test(t.e.message),t.e?.message);
await db.exec("update public.push_reg_quota set bucket=bucket-interval '1 hour'");
await db.exec('select public.purge_push()'); ok('las horas cerradas se siguen borrando',(await q('select 1 from public.push_reg_quota')).length===0);
ok('y a la hora siguiente se puede de nuevo',(await alta(uid()))===null);
ok('sin sesión sigue sin poder',/permission denied/.test((await alta(uid(),'UTC','anon'))?.message));
await pega('013a_push_tablas.sql'); ok('re-pegar 013a la deshace, y la verificación lo dice',(await q(VERIF))[0].avisos_en_utc===false);
await pega('015_baja_push_sin_sesion.sql'); await pega('017_push_zona_horaria.sql');
await pega('017_rollback.sql'); await pega('017_rollback.sql');
ok('vuelta atrás: funciones y permisos idénticos a antes',await estado()===antes);
await pega('017_push_zona_horaria.sql'); ok('y volver a aplicarla',(await q(VERIF))[0].avisos_en_utc===true);
await db.exec('drop function public.purge_push()');
ok('sin 013b no se aplica y lo dice',/falta correr 013a y 013b/.test((await falla(pega('017_push_zona_horaria.sql')))?.message));
console.log(mal?`\n${mal} MAL`:'\nTODO BIEN');
process.exitCode=mal?1:0;
