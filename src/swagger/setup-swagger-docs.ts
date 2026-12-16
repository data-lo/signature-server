import { INestApplication, Logger, Type } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

import { ApiKeyModule } from 'src/api-key/api-key.module';
import { AuthModule } from 'src/auth/auth.module';
import { GLOBAL_API_PREFIX } from 'src/common/constants/api-prefix.constants';
import { DirectoryModule } from 'src/directory/directory.module';
import { DocumentModule } from 'src/document/document.module';
import {
  INTEGRATION_API_KEY_SECURITY,
  INTEGRATION_API_KEY_SECURITY_SCHEME,
} from 'src/document/integration/docs/api-integration-documents-common.docs';
import {
  createIntegrationOpenApiDocument,
  INTEGRATION_OPENAPI_TITLE,
} from 'src/document/integration/openapi/create-integration-openapi-document';
import { integrationApiPublicUrl } from 'src/document/integration/openapi/integration-api-public-url';
import {
  hasUnrecognizedIntegrationSwaggerValue,
  INTEGRATION_SWAGGER_ENV,
  isIntegrationSwaggerEnabled,
  removeIntegrationOperations,
} from 'src/document/integration/openapi/integration-swagger';
import { IntegrationSettingsModule } from 'src/integration-settings/integration-settings.module';
import { OutboundWebhooksModule } from 'src/outbound-webhooks/outbound-webhooks.module';
import { BillingModule } from 'src/billing/billing.module';
import { SignatureModule } from 'src/signature/signature.module';
import { SigningWorkflowsModule } from 'src/signing-workflows/signing-workflows.module';
import { UserModule } from 'src/user/user.module';

/** Ruta del Swagger general, con el prefijo global (`SwaggerModule.setup` no lo agrega). */
export const GENERAL_SWAGGER_PATH = `${GLOBAL_API_PREFIX}/docs`;

/** Ruta del Swagger de la API de integración. */
export const INTEGRATION_SWAGGER_PATH = `${GLOBAL_API_PREFIX}/integration/docs`;

/** Módulos cuyos controllers documenta el Swagger general. */
export const GENERAL_SWAGGER_MODULES: Type[] = [
  UserModule,
  DocumentModule,
  SignatureModule,
  AuthModule,
  DirectoryModule,
  ApiKeyModule,
  IntegrationSettingsModule,
  // Configuración del endpoint de webhooks salientes (`/integration/webhooks/endpoint`).
  OutboundWebhooksModule,
  // Datos fiscales del cliente (`/billing/tax-details`); sus rutas internas llevan
  // `@ApiExcludeController()`.
  BillingModule,
  // Firma por lotes (`/signing-batches`), provisional: responde 501.
  SigningWorkflowsModule,
];

/** Opciones de `setupSwaggerDocs`; por omisión, las del servidor real. */
export interface SetupSwaggerDocsOptions {
  /** Módulos que documenta el Swagger general. */
  modules?: Type[];
  /** Variables de entorno de las que se lee `ENABLE_INTEGRATION_SWAGGER`. */
  env?: NodeJS.ProcessEnv;
  /** Logger del aviso de arranque. */
  logger?: Pick<Logger, 'log' | 'warn'>;
}

/**
 * Publica la documentación Swagger del servidor: siempre el Swagger general (`/api/v1/docs`) y,
 * sólo con `ENABLE_INTEGRATION_SWAGGER=true`, el de la API de integración
 * (`/api/v1/integration/docs`).
 *
 * Con la documentación de integración desactivada (sin la variable, como en producción):
 * - no se registran `/api/v1/integration/docs`, `-json` ni `-yaml`, así que responden 404;
 * - el Swagger general (`/api/v1/docs`, `-json` y `-yaml`) se publica sin las rutas
 *   `/api/v1/integration/...` ni los esquemas y la seguridad que sólo ellas usaban
 *   (`removeIntegrationOperations`).
 *
 * Activada, el general las incluye y el de integración se arma a partir de él
 * (`createIntegrationOpenApiDocument`), con `servers` de `INTEGRATION_API_PUBLIC_URL`; una URL mal
 * escrita detiene el arranque. Ninguna de las dos cosas cambia los endpoints de integración, que
 * siguen con su API key y sus permisos.
 *
 * Tiene que llamarse después de `applyGlobalApiPrefix` (el documento lee las rutas ya resueltas) y
 * antes de `listen()`. Ningún Swagger pasa por los guards: lo sirve directamente el adaptador HTTP.
 *
 * @param app - Aplicación de Nest, todavía sin escuchar.
 * @param options - Módulos, entorno y logger; por omisión, los del servidor.
 * @returns Si se publicó la documentación de integración.
 *
 * @throws {Error} Si la documentación de integración está activa e `INTEGRATION_API_PUBLIC_URL` es
 *   inválida.
 *
 * @example
 * ```ts
 * applyGlobalApiPrefix(app);
 * setupSwaggerDocs(app); // { integrationDocsEnabled: false } en producción
 * await app.listen(port);
 * ```
 */
export function setupSwaggerDocs(
  app: INestApplication,
  options: SetupSwaggerDocsOptions = {},
): { integrationDocsEnabled: boolean } {
  const env = options.env ?? process.env;
  const logger = options.logger ?? new Logger('Swagger');
  const integrationDocsEnabled = isIntegrationSwaggerEnabled(env);

  const config = new DocumentBuilder()
    .setTitle('Signature Server API')
    .setDescription('API para gestión de firmas digitales y documentos')
    .setVersion('1.0')
    .addApiKey({ type: 'apiKey', name: 'x-api-key', in: 'header' }, 'x-api-key')
    .addBearerAuth(
      { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      'access-token',
    )
    // API key de organización de la API de integración (`/integration/...`). Mismo header que la
    // llave interna `x-api-key` de arriba, pero es otra cosa: la emite cada organización.
    .addApiKey(
      INTEGRATION_API_KEY_SECURITY_SCHEME,
      INTEGRATION_API_KEY_SECURITY,
    )
    .build();

  const generalDocument = SwaggerModule.createDocument(app, config, {
    include: options.modules ?? GENERAL_SWAGGER_MODULES,
  });

  if (!integrationDocsEnabled) {
    SwaggerModule.setup(
      GENERAL_SWAGGER_PATH,
      app,
      removeIntegrationOperations(generalDocument),
    );
    if (hasUnrecognizedIntegrationSwaggerValue(env)) {
      logger.warn(
        `${INTEGRATION_SWAGGER_ENV}=«${env[INTEGRATION_SWAGGER_ENV]}» no es true ni false: la documentación de la API de integración queda desactivada.`,
      );
    } else {
      logger.log(
        `Documentación de la API de integración desactivada (${INTEGRATION_SWAGGER_ENV} distinto de true).`,
      );
    }
    return { integrationDocsEnabled };
  }

  SwaggerModule.setup(GENERAL_SWAGGER_PATH, app, generalDocument);
  // Contrato de los clientes: sólo `/api/v1/integration/...` y sólo `X-API-Key`. Sale del
  // documento general para que DTOs y respuestas sean los mismos. `servers` sale de
  // `INTEGRATION_API_PUBLIC_URL` (sólo staging): el host al que el playground de Mintlify manda las
  // peticiones.
  SwaggerModule.setup(
    INTEGRATION_SWAGGER_PATH,
    app,
    createIntegrationOpenApiDocument(generalDocument, {
      serverUrl: integrationApiPublicUrl(),
    }),
    { customSiteTitle: INTEGRATION_OPENAPI_TITLE },
  );
  logger.log(
    `Documentación de la API de integración publicada en /${INTEGRATION_SWAGGER_PATH}.`,
  );
  return { integrationDocsEnabled };
}
