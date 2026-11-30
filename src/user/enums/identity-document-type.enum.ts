/**
 * Documento de identidad con el que Didit verificó a un usuario; vive en
 * `personal_information.identity_document_type`.
 *
 * - `NATIONAL_ID`: identificación nacional (INE). Tiene dos caras: se guardan y se sellan la
 *   imagen frontal y la trasera.
 * - `PASSPORT`: pasaporte. Sólo tiene la página de datos, que se guarda como imagen frontal; la
 *   trasera puede faltar.
 *
 * `NULL` en la columna significa que no hay verificación con imágenes o que Didit reportó un tipo
 * que Signature no reconoce: el sellado de firma simple lo rechaza con un error explícito.
 */
export enum IDENTITY_DOCUMENT_TYPE_ENUM {
  NATIONAL_ID = 'NATIONAL_ID',
  PASSPORT = 'PASSPORT',
}
