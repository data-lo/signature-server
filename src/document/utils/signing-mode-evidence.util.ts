import { SIGNING_SCOPE_ENUM } from '../enum/signing-scope.enum';

/** Modo y lote con los que se registra una firma exitosa en `collaborators`. */
export interface SigningModeEvidence {
  signingScope: SIGNING_SCOPE_ENUM;
  signatureBatchId: string | null;
}

/**
 * Arma el modo y el lote que se guardan junto con la evidencia de una firma exitosa.
 *
 * Sin lote, la firma es `INDIVIDUAL` y `signatureBatchId` queda en `null`; con lote, es `BATCH` y
 * apunta a él. Son las dos únicas combinaciones que admite `CHK_collaborators_signing_mode_batch`,
 * así que construirlas siempre desde aquí evita escribir una que la base vaya a rechazar.
 *
 * @param signatureBatchId - Lote de firma masiva del que sale la firma, o `null`/`undefined` si
 *   se firmó un documento por sí solo.
 * @returns `{ signingScope, signatureBatchId }` listo para el `UPDATE` del colaborador.
 *
 * @throws {Error} Si `signatureBatchId` es una cadena vacía: un lote sin id es un error del
 *   llamador, no una firma individual.
 *
 * @example
 * ```ts
 * buildSigningModeEvidence(); // { signingScope: 'INDIVIDUAL', signatureBatchId: null }
 * buildSigningModeEvidence('b-1'); // { signingScope: 'BATCH', signatureBatchId: 'b-1' }
 * ```
 */
export function buildSigningModeEvidence(
  signatureBatchId?: string | null,
): SigningModeEvidence {
  if (signatureBatchId === undefined || signatureBatchId === null) {
    return {
      signingScope: SIGNING_SCOPE_ENUM.INDIVIDUAL,
      signatureBatchId: null,
    };
  }
  if (signatureBatchId.trim() === '') {
    throw new Error('Una firma en lote necesita el id de su lote.');
  }
  return { signingScope: SIGNING_SCOPE_ENUM.BATCH, signatureBatchId };
}
