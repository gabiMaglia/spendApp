/** Doble de `confianza/deviceKeys`: el registro de claves por cuenta, en memoria. */
export function registroDeClaves() {
  const registro = { red: true, claves: {} as Record<string, string[]>, consultas: [] as string[] };
  const queryAccountKeys = async (cuenta: string) => {
    registro.consultas.push(cuenta);
    return registro.red ? { ok: true, keys: registro.claves[cuenta] ?? [] } : { ok: false, keys: [] };
  };
  return {
    __registro: registro,
    queryAccountKeys,
    fetchAccountKeys: async (cuenta: string) => (await queryAccountKeys(cuenta)).keys,
    registerDeviceKey: async () => ({ ok: true, alreadyThere: false }),
    verifyMyKeyRegistered: async () => 'registrada',
  };
}
