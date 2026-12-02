import { frontendBaseUrl } from 'src/common/utils/frontend-url.util';

/** Ruta de la pantalla «Identidad y firma» de la app. */
export const SIGNING_SETUP_PATH = '/dashboard/personal-documents/identity';

/**
 * Enlace a la pantalla de configuración de firma («Identidad y firma»), donde el usuario verifica
 * su identidad con Didit y registra su firma.
 *
 * Va directo bajo `/dashboard`: sin sesión, el middleware de la app manda a
 * `/login?returnTo=/dashboard/personal-documents/identity` y, tras iniciar sesión, vuelve aquí.
 *
 * @returns La URL absoluta de la pantalla.
 *
 * @throws Nada.
 *
 * @example
 * ```ts
 * buildSigningSetupUrl(); // 'http://localhost:3001/dashboard/personal-documents/identity'
 * ```
 */
export function buildSigningSetupUrl(): string {
  return `${frontendBaseUrl()}${SIGNING_SETUP_PATH}`;
}
