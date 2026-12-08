/**
 * Estados por los que pasa un documento (historia "Estandarizar los estados del documento en
 * backend y frontend"; ver migración `StandardizeDocumentStatuses`).
 *
 * `SIGNED` ya no existe. Decía "firmaron todos", pero callaba lo que viene después: la constancia
 * de conservación NOM-151, que se emite en segundo plano y puede tardar, reintentarse o detenerse.
 * Un documento firmado por todos y sin constancia no estaba terminado, y no había forma de verlo.
 * Ahora la firma completa se reparte en tres estados según la certificación:
 *
 * - `CERTIFICATION_PENDING`: firmaron todos y la certificación se procesa o espera un reintento
 *   automático.
 * - `CERTIFICATION_FAILED`: firmaron todos, pero la certificación se detuvo y requiere revisión.
 * - `COMPLETED`: firmaron todos y la certificación terminó, o el documento no la requiere.
 *
 * El estado general del documento NO dice nada de cada participante: si alguien ya firmó o si le
 * toca lo dice `participation` (ver `DOCUMENT_PARTICIPATION_ENUM`).
 *
 * `PENDING_APPROVAL` es el único estado desde el que un reviewer puede aprobar o rechazar, y
 * `PENDING_SIGNATURE` el único desde el que se puede firmar (ver `SignDocumentUseCase`).
 */
export enum DOCUMENT_STATUS_ENUM {
  /** Creado; el proceso todavía no avanza. */
  CREATED = 'CREATED',
  /** Esperando la decisión del reviewer asignado. Ningún firmante puede firmar ni es notificado. */
  PENDING_APPROVAL = 'PENDING_APPROVAL',
  /** El flujo de firma está abierto y falta al menos una firma. */
  PENDING_SIGNATURE = 'PENDING_SIGNATURE',
  /** Firmaron todos; la certificación se procesa o espera un reintento automático. */
  CERTIFICATION_PENDING = 'CERTIFICATION_PENDING',
  /** Firmaron todos; la certificación se detuvo y requiere revisión. */
  CERTIFICATION_FAILED = 'CERTIFICATION_FAILED',
  /** Firmaron todos y la certificación terminó (o el documento no la requiere). Final y exitoso. */
  COMPLETED = 'COMPLETED',
  /** Rechazado, por un firmante durante la firma o por el reviewer al negar la aprobación. */
  REJECTED = 'REJECTED',
  /** Venció antes de completar el proceso. */
  EXPIRED = 'EXPIRED',
  /** Se solicitó la cancelación y falta confirmarla. */
  CANCELLATION_PENDING = 'CANCELLATION_PENDING',
  /** Se confirmó la cancelación. */
  CANCELLED = 'CANCELLED',
}

/**
 * Estados en los que el documento ya tiene TODAS sus firmas, haya terminado o no la certificación.
 *
 * Es el reemplazo de las comprobaciones `status === SIGNED`: descargar el PDF final, la vista
 * pública, el XML de auditoría, archivar, solicitar la cancelación o el recuento de documentos
 * firmados dependen de que firmaran todos, no de que exista la constancia.
 */
export const FULLY_SIGNED_DOCUMENT_STATUSES: readonly DOCUMENT_STATUS_ENUM[] = [
  DOCUMENT_STATUS_ENUM.CERTIFICATION_PENDING,
  DOCUMENT_STATUS_ENUM.CERTIFICATION_FAILED,
  DOCUMENT_STATUS_ENUM.COMPLETED,
];

/**
 * Estados mientras la certificación no termina. Sólo entre ellos se mueve el documento cuando
 * cambia su trabajo de sellado: un documento ya `COMPLETED`, cancelado o en cancelación no vuelve
 * atrás por lo que haga el worker.
 */
export const CERTIFICATION_DOCUMENT_STATUSES: readonly DOCUMENT_STATUS_ENUM[] =
  [
    DOCUMENT_STATUS_ENUM.CERTIFICATION_PENDING,
    DOCUMENT_STATUS_ENUM.CERTIFICATION_FAILED,
  ];

/**
 * Valor que se aceptaba antes en los filtros `statuses` (`?statuses=SIGNED`) y que se sigue
 * aceptando por compatibilidad: se expande a `FULLY_SIGNED_DOCUMENT_STATUSES`. Lo usan las
 * integraciones y la versión anterior de la app mientras ésta se despliega.
 *
 * @deprecated Filtra por `CERTIFICATION_PENDING`, `CERTIFICATION_FAILED` o `COMPLETED`.
 */
export const LEGACY_SIGNED_DOCUMENT_STATUS = 'SIGNED';

/**
 * Indica si el documento ya tiene todas sus firmas.
 *
 * @param status - Estado del documento.
 * @returns `true` en `CERTIFICATION_PENDING`, `CERTIFICATION_FAILED` y `COMPLETED`.
 * @throws Nunca lanza.
 *
 * @example
 * ```ts
 * isFullySignedDocumentStatus(DOCUMENT_STATUS_ENUM.CERTIFICATION_PENDING); // true
 * isFullySignedDocumentStatus(DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE); // false
 * ```
 */
export function isFullySignedDocumentStatus(
  status: DOCUMENT_STATUS_ENUM | null | undefined,
): boolean {
  return (
    status !== null &&
    status !== undefined &&
    FULLY_SIGNED_DOCUMENT_STATUSES.includes(status)
  );
}
