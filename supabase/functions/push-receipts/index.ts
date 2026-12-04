// Edge Function `push-receipts` (T-298 · ADR-018). La invoca el cron
// `push_receipts` cada 15 min (sólo si hay tickets) con POST {} y el mismo
// `x-push-secret` que `push`. Consulta los receipts a Expo, borra de
// push_tokens los DeviceNotRegistered y de push_tickets los ya procesados.
// Secretos y deploy: ver el runbook en ../push/index.ts (mismas variables).
import { handleReceipts } from '../_shared/handlers.ts';
import { serve } from '../_shared/runtime.ts';

serve(handleReceipts);
