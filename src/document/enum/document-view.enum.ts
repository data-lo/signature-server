/**
 * Las cuatro maneras de mirar la MISMA bandeja.
 *
 * Sustituye a las tres pantallas segmentadas ("Por firmar", "Enviados para firma",
 * "Completados"), que eran tres rutas distintas del frontend pidiéndole al mismo endpoint
 * combinaciones de `participantEmail`/`email`/`status`. El problema no era la duplicación sino
 * que la regla vivía en el cliente: cada pantalla armaba su consulta a mano, así que "qué
 * significa que un documento me toque a mí" se contestaba distinto según quién preguntara —y
 * ninguna de las tres podía combinarse con las demás.
 *
 * Ahora el criterio es del servidor y `view` sólo lo nombra. No cambia QUÉ documentos puede ver
 * el usuario —eso lo decide el acceso, que se aplica siempre— sino cuáles de esos se listan.
 */
export enum DOCUMENT_VIEW_ENUM {
  /**
   * "Pendientes de firma": participo como FIRMANTE, mi firma sigue pendiente y el documento sigue
   * esperando firmas (`PENDING_APPROVAL` o `PENDING_SIGNATURE`). En cuanto firmo, sale de aquí y
   * pasa a `PENDING` si el documento sigue esperando a otros.
   *
   * NO exige que sea mi turno: ni en el orden de una firma secuencial ni mientras el documento
   * espera la aprobación del revisor. Revisores y testigos no entran: no se les pide una firma.
   */
  REQUIRES_MY_SIGNATURE = 'requires_my_signature',

  /**
   * Los que YO mandé a firmar (`documents.created_by`), sin importar en qué estado estén.
   *
   * Ojo: la sección "Enviados para firma" pedía `email=<mi correo>`, que el backend traducía a
   * "creados por mí O donde participo" — así que colaba en esa lista documentos ajenos donde yo
   * sólo firmaba. Acá significa lo que dice: creados por mí.
   */
  CREATED_BY_ME = 'created_by_me',

  /**
   * "En proceso": documentos pendientes (esperan aprobación, firmas o la resolución de una
   * cancelación) en los que participo —como firmante, revisor, testigo o porque los creé— y en
   * los que ya no me falta firmar: ya firmé y esperan a otros, o participo sin tener que firmar.
   *
   * Es el complemento de `REQUIRES_MY_SIGNATURE`: lo que espera mi firma está allá y no aquí.
   * Deja fuera los borradores (`CREATED`), los estados finales —entre ellos los firmados por
   * todos— y los documentos de la organización en los que no participo (ésos sólo se ven en
   * `ALL`).
   */
  PENDING = 'pending',

  /** Los que ya terminaron su flujo de firma, participe yo o los haya creado. */
  COMPLETED = 'completed',

  /** Todo lo que puedo ver, sin recorte: el punto de partida de una búsqueda libre. */
  ALL = 'all',
}
