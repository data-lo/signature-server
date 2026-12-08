import { EntityManager, In } from 'typeorm';

import { DocumentEntity } from '../../entities/document.entity';
import {
  CERTIFICATION_DOCUMENT_STATUSES,
  DOCUMENT_STATUS_ENUM,
} from '../../enum/document-status.enum';
import { SEALING_JOB_STATUS_ENUM } from '../enums/sealing-job-status.enum';

/**
 * Estado que le corresponde a un documento firmado por todos según su trabajo de sellado.
 *
 * - `PENDING`, `PROCESSING` y `RETRY_SCHEDULED` → `CERTIFICATION_PENDING`: se procesa o espera un
 *   reintento automático.
 * - `DEAD` y `RECONCILIATION_REQUIRED` → `CERTIFICATION_FAILED`: nada automático lo va a mover; lo
 *   revisa una persona.
 * - `COMPLETED` → `COMPLETED`.
 *
 * @param jobStatus - Estado del trabajo de sellado.
 * @returns El estado del documento.
 * @throws Nunca lanza.
 *
 * @example
 * ```ts
 * documentStatusForSealingJob(SEALING_JOB_STATUS_ENUM.RETRY_SCHEDULED); // CERTIFICATION_PENDING
 * documentStatusForSealingJob(SEALING_JOB_STATUS_ENUM.DEAD); // CERTIFICATION_FAILED
 * ```
 */
export function documentStatusForSealingJob(
  jobStatus: SEALING_JOB_STATUS_ENUM,
): DOCUMENT_STATUS_ENUM {
  switch (jobStatus) {
    case SEALING_JOB_STATUS_ENUM.COMPLETED:
      return DOCUMENT_STATUS_ENUM.COMPLETED;
    case SEALING_JOB_STATUS_ENUM.DEAD:
    case SEALING_JOB_STATUS_ENUM.RECONCILIATION_REQUIRED:
      return DOCUMENT_STATUS_ENUM.CERTIFICATION_FAILED;
    case SEALING_JOB_STATUS_ENUM.PENDING:
    case SEALING_JOB_STATUS_ENUM.PROCESSING:
    case SEALING_JOB_STATUS_ENUM.RETRY_SCHEDULED:
    default:
      return DOCUMENT_STATUS_ENUM.CERTIFICATION_PENDING;
  }
}

/**
 * Alinea el estado de los documentos con el de su trabajo de sellado.
 *
 * Sólo mueve documentos que siguen en certificación (`CERTIFICATION_PENDING` o
 * `CERTIFICATION_FAILED`): uno ya `COMPLETED`, cancelado o en cancelación conserva su estado
 * aunque el worker termine después. Corre con el `manager` de quien cambia el trabajo, para que
 * los dos cambios se confirmen o se reviertan juntos.
 *
 * @param manager - Transacción en curso.
 * @param documentIds - Documentos cuyo trabajo cambió.
 * @param jobStatus - Estado nuevo del trabajo.
 * @returns Documentos actualizados.
 * @throws {QueryFailedError} Si falla la escritura.
 *
 * @example
 * ```ts
 * await syncDocumentStatusWithSealingJob(manager, [job.documentId], SEALING_JOB_STATUS_ENUM.COMPLETED);
 * ```
 */
export async function syncDocumentStatusWithSealingJob(
  manager: EntityManager,
  documentIds: string[],
  jobStatus: SEALING_JOB_STATUS_ENUM,
): Promise<number> {
  if (documentIds.length === 0) {
    return 0;
  }
  const result = await manager.update(
    DocumentEntity,
    {
      id: In(documentIds),
      status: In([...CERTIFICATION_DOCUMENT_STATUSES]),
    },
    { status: documentStatusForSealingJob(jobStatus) },
  );
  return result.affected ?? 0;
}
