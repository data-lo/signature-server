/**
 * Vigencia del JWT de sesión: **4 horas** desde su emisión.
 *
 * Es una regla de producto y vive en el código, no en `JWT_EXPIRES_IN`: si dependiera de una
 * variable, un entorno con un valor viejo (p. ej. `24h`) seguiría emitiendo sesiones de otra
 * duración sin que nadie lo notara. El frontend no la repite: la cookie de sesión vence con el
 * `exp` del propio token (`setAuthToken` en signature-app), así que cambiarla aquí basta.
 *
 * El cierre de sesión no espera a que venza: `logout` pone el `jti` en la lista negra de Redis
 * hasta el `exp` del token, y el cliente borra su cookie.
 */
export const ACCESS_TOKEN_TTL_SECONDS = 4 * 60 * 60;
