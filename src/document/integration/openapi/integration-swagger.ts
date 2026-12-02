import { OpenAPIObject } from '@nestjs/swagger';

import {
  INTEGRATION_API_KEY_SECURITY,
  INTEGRATION_OPENAPI_TAGS,
} from '../docs/api-integration-documents-common.docs';
import {
  collectReferencedSchemas,
  INTEGRATION_OPENAPI_PATH_PREFIX,
} from './create-integration-openapi-document';

/** Variable de entorno que publica la documentación Swagger de la API de integración. */
export const INTEGRATION_SWAGGER_ENV = 'ENABLE_INTEGRATION_SWAGGER';

/** Métodos HTTP de un `PathItemObject`; lo demás (`parameters`, `summary`…) no es una operación. */
const HTTP_METHODS = [
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace',
] as const;

type Paths = OpenAPIObject['paths'];

/**
 * Lee `ENABLE_INTEGRATION_SWAGGER`: si la documentación Swagger de la API de integración se
 * publica (`/api/v1/integration/docs`, `-json` y `-yaml`) y si sus operaciones aparecen en el
 * Swagger general (`/api/v1/docs`).
 *
 * Sólo `true` (sin distinguir mayúsculas ni espacios alrededor) la activa. Sin la variable, vacía o
 * con cualquier otro valor queda desactivada: el modo seguro es el de producción, así que un error
 * de escritura en el despliegue oculta la documentación en vez de publicarla.
 *
 * No toca los endpoints de integración: siguen respondiendo con su API key y sus permisos.
 *
 * @param env - Variables de entorno; por omisión, `process.env`.
 * @returns `true` si la documentación de integración debe publicarse.
 *
 * @throws Nada.
 *
 * @example
 * ```ts
 * isIntegrationSwaggerEnabled({ ENABLE_INTEGRATION_SWAGGER: 'true' }); // true
 * isIntegrationSwaggerEnabled({}); // false
 * isIntegrationSwaggerEnabled({ ENABLE_INTEGRATION_SWAGGER: '1' }); // false
 * ```
 */
export function isIntegrationSwaggerEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env[INTEGRATION_SWAGGER_ENV]?.trim().toLowerCase() === 'true';
}

/**
 * Indica si `ENABLE_INTEGRATION_SWAGGER` trae un valor que no es `true` ni `false` (ni vacío), para
 * avisar en el arranque de que se tomó como desactivada.
 *
 * @param env - Variables de entorno; por omisión, `process.env`.
 * @returns `true` si el valor no se reconoce.
 *
 * @throws Nada.
 *
 * @example
 * ```ts
 * hasUnrecognizedIntegrationSwaggerValue({ ENABLE_INTEGRATION_SWAGGER: 'yes' }); // true
 * hasUnrecognizedIntegrationSwaggerValue({ ENABLE_INTEGRATION_SWAGGER: 'FALSE' }); // false
 * ```
 */
export function hasUnrecognizedIntegrationSwaggerValue(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const value = env[INTEGRATION_SWAGGER_ENV]?.trim().toLowerCase();
  return !!value && value !== 'true' && value !== 'false';
}

/**
 * Quita la API de integración del documento Swagger general, para cuando su documentación está
 * desactivada.
 *
 * Es una función pura: trabaja sobre una copia de `source`. Quita:
 * - los `paths` que empiezan con `/api/v1/integration/`;
 * - los esquemas que sólo alcanzaban esas operaciones (DTOs, respuestas y payloads de webhooks de
 *   integración); los que también usa otra operación, o que no usaba ninguna, se conservan;
 * - el esquema de seguridad `integration-api-key`, si ya no lo declara ninguna operación;
 * - los tags de integración (`INTEGRATION_OPENAPI_TAGS`) del listado global que ya no usa nadie.
 *
 * El resto del documento —operaciones, seguridad e información— queda igual.
 *
 * @param source - Documento generado por `SwaggerModule.createDocument`.
 * @returns El documento general sin rastro de la API de integración.
 *
 * @throws Nada.
 *
 * @example
 * ```ts
 * const general = removeIntegrationOperations(SwaggerModule.createDocument(app, config));
 * Object.keys(general.paths).some((path) => path.startsWith('/api/v1/integration/')); // false
 * ```
 */
export function removeIntegrationOperations(
  source: OpenAPIObject,
): OpenAPIObject {
  const copy: OpenAPIObject = structuredClone(source);

  const kept: Paths = {};
  const removed: Paths = {};
  for (const [path, pathItem] of Object.entries(copy.paths ?? {})) {
    if (path.startsWith(INTEGRATION_OPENAPI_PATH_PREFIX))
      removed[path] = pathItem;
    else kept[path] = pathItem;
  }
  copy.paths = kept;

  const schemas = copy.components?.schemas;
  if (schemas) {
    const stillUsed = collectReferencedSchemas(kept, schemas);
    for (const name of Object.keys(
      collectReferencedSchemas(removed, schemas),
    )) {
      if (!(name in stillUsed)) delete schemas[name];
    }
  }

  const securitySchemes = copy.components?.securitySchemes;
  if (
    securitySchemes &&
    !declaresSecurity(kept, copy.security, INTEGRATION_API_KEY_SECURITY)
  ) {
    delete securitySchemes[INTEGRATION_API_KEY_SECURITY];
  }

  if (copy.tags) {
    const integrationTags = new Set<string>(
      INTEGRATION_OPENAPI_TAGS.map((tag) => tag.name),
    );
    const usedTags = tagsOf(kept);
    copy.tags = copy.tags.filter(
      (tag) => !integrationTags.has(tag.name) || usedTags.has(tag.name),
    );
  }

  return copy;
}

/**
 * Indica si alguna operación (o la seguridad global) declara un esquema de seguridad.
 *
 * @param paths - Operaciones a revisar.
 * @param globalSecurity - Seguridad global del documento.
 * @param scheme - Nombre del esquema de seguridad.
 * @returns `true` si alguien lo declara.
 *
 * @throws Nada.
 *
 * @example
 * ```ts
 * declaresSecurity(paths, document.security, 'integration-api-key');
 * ```
 */
function declaresSecurity(
  paths: Paths,
  globalSecurity: OpenAPIObject['security'],
  scheme: string,
): boolean {
  const declares = (security: OpenAPIObject['security']) =>
    (security ?? []).some((requirement) => scheme in requirement);

  if (declares(globalSecurity)) return true;
  return Object.values(paths).some((pathItem) =>
    HTTP_METHODS.some((method) => declares(pathItem[method]?.security)),
  );
}

/**
 * Los tags que usan las operaciones.
 *
 * @param paths - Operaciones a revisar.
 * @returns Los nombres de sus tags, sin repetir.
 *
 * @throws Nada.
 *
 * @example
 * ```ts
 * tagsOf(paths); // Set { 'Directory', 'Auth', … }
 * ```
 */
function tagsOf(paths: Paths): Set<string> {
  const tags = new Set<string>();
  for (const pathItem of Object.values(paths)) {
    for (const method of HTTP_METHODS) {
      for (const tag of pathItem[method]?.tags ?? []) tags.add(tag);
    }
  }
  return tags;
}
