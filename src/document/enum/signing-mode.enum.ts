/**
 * Cómo quedó registrada la firma exitosa de un colaborador (`collaborators.signing_mode`).
 *
 * - `INDIVIDUAL`: firmó ese documento por sí solo, con cualquiera de los flujos actuales.
 * - `BATCH`: la firma salió de una solicitud de firma masiva; `signature_batch_id` apunta al lote.
 *
 * La columna es `VARCHAR` con un `CHECK` (no un enum de Postgres), como pide el modelo de datos de
 * la firma masiva. `NULL` significa "sin firma registrada con este dato": colaboradores que no han
 * firmado y firmas anteriores a la migración `AddSigningModeToCollaborators` que no entraron al
 * backfill.
 */
export enum SIGNING_MODE_ENUM {
  INDIVIDUAL = 'INDIVIDUAL',
  BATCH = 'BATCH',
}
