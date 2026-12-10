import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';

import { AccountsController } from 'src/account/accounts.controller';
import { OrganizationApiKeysController } from 'src/api-key/organization-api-keys.controller';
import { AuthController } from 'src/auth/auth.controller';
import { applyGlobalApiPrefix } from 'src/common/constants/api-prefix.constants';
import { IntegrationApiSettingsController } from 'src/integration-settings/integration-api-settings.controller';
import { IntegrationSettingsController } from 'src/integration-settings/integration-settings.controller';
import { IntegrationWebhookEndpointController } from 'src/outbound-webhooks/controllers/integration-webhook-endpoint.controller';

import {
  INTEGRATION_API_KEY_SECURITY,
  INTEGRATION_API_KEY_SECURITY_SCHEME,
  INTEGRATION_DOCUMENTS_TAG,
} from '../docs/api-integration-documents-common.docs';
import { IntegrationDocumentsController } from '../integration-documents.controller';
import { IntegrationOrganizationController } from '../integration-organization.controller';
import {
  createIntegrationOpenApiDocument,
  findSchemaRefs,
  INTEGRATION_OPENAPI_PATH_PREFIX,
} from './create-integration-openapi-document';
import {
  hasUnrecognizedIntegrationSwaggerValue,
  INTEGRATION_SWAGGER_ENV,
  isIntegrationSwaggerEnabled,
  removeIntegrationOperations,
} from './integration-swagger';

const isIntegrationPath = (path: string) =>
  path.startsWith(INTEGRATION_OPENAPI_PATH_PREFIX);

describe('isIntegrationSwaggerEnabled', () => {
  it.each([
    ['true', true],
    ['TRUE', true],
    ['  True ', true],
    ['false', false],
    ['', false],
    ['1', false],
    ['yes', false],
    ['on', false],
  ])('%p → %p', (value, expected) => {
    expect(
      isIntegrationSwaggerEnabled({ [INTEGRATION_SWAGGER_ENV]: value }),
    ).toBe(expected);
  });

  it('sin la variable queda desactivada', () => {
    expect(isIntegrationSwaggerEnabled({})).toBe(false);
  });

  it('por omisión lee process.env', () => {
    const previous = process.env[INTEGRATION_SWAGGER_ENV];
    try {
      process.env[INTEGRATION_SWAGGER_ENV] = 'true';
      expect(isIntegrationSwaggerEnabled()).toBe(true);
      delete process.env[INTEGRATION_SWAGGER_ENV];
      expect(isIntegrationSwaggerEnabled()).toBe(false);
    } finally {
      if (previous === undefined) delete process.env[INTEGRATION_SWAGGER_ENV];
      else process.env[INTEGRATION_SWAGGER_ENV] = previous;
    }
  });
});

describe('hasUnrecognizedIntegrationSwaggerValue', () => {
  it.each([
    [undefined, false],
    ['', false],
    ['true', false],
    ['False', false],
    ['yes', true],
    ['1', true],
  ])('%p → %p', (value, expected) => {
    const env = value === undefined ? {} : { [INTEGRATION_SWAGGER_ENV]: value };
    expect(hasUnrecognizedIntegrationSwaggerValue(env)).toBe(expected);
  });
});

describe('removeIntegrationOperations', () => {
  describe('con los controllers reales', () => {
    let app: INestApplication;
    let general: OpenAPIObject;
    let generalSnapshot: string;
    let result: OpenAPIObject;

    beforeAll(async () => {
      // La API de integración junto a controllers que deben seguir en el Swagger general:
      // administración de llaves y de la configuración de integración (JWT), cuentas y auth.
      const moduleRef = await Test.createTestingModule({
        controllers: [
          IntegrationDocumentsController,
          IntegrationOrganizationController,
          IntegrationApiSettingsController,
          IntegrationWebhookEndpointController,
          IntegrationSettingsController,
          OrganizationApiKeysController,
          AccountsController,
          AuthController,
        ],
      })
        .useMocker(() => ({}))
        .compile();

      app = moduleRef.createNestApplication();
      applyGlobalApiPrefix(app);

      // Mismos esquemas de seguridad que `setupSwaggerDocs`.
      general = SwaggerModule.createDocument(
        app,
        new DocumentBuilder()
          .addApiKey(
            { type: 'apiKey', name: 'x-api-key', in: 'header' },
            'x-api-key',
          )
          .addBearerAuth(
            { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
            'access-token',
          )
          .addApiKey(
            INTEGRATION_API_KEY_SECURITY_SCHEME,
            INTEGRATION_API_KEY_SECURITY,
          )
          .build(),
      );
      generalSnapshot = JSON.stringify(general);
      result = removeIntegrationOperations(general);
    });

    afterAll(async () => {
      await app?.close();
    });

    it('el documento de partida tiene rutas de integración y otras (si no, no probaría nada)', () => {
      const paths = Object.keys(general.paths);
      expect(paths.filter(isIntegrationPath).length).toBeGreaterThan(5);
      expect(
        paths.filter((path) => !isIntegrationPath(path)).length,
      ).toBeGreaterThan(5);
    });

    it('no deja ninguna ruta /api/v1/integration/', () => {
      expect(Object.keys(result.paths).filter(isIntegrationPath)).toEqual([]);
    });

    it('conserva intactas las demás rutas, incluida la administración de la integración', () => {
      const others = Object.fromEntries(
        Object.entries(general.paths).filter(
          ([path]) => !isIntegrationPath(path),
        ),
      );

      expect(result.paths).toEqual(others);
      expect(Object.keys(result.paths)).toEqual(
        expect.arrayContaining([
          '/api/v1/organizations/{organizationId}/integration-settings',
          '/api/v1/organizations/{organizationId}/api-keys',
        ]),
      );
    });

    it('quita los esquemas que sólo usaba la API de integración', () => {
      const integrationOnly = Object.keys(
        createIntegrationOpenApiDocument(general).components!.schemas!,
      ).filter((name) => !findSchemaRefs(result.paths).has(name));

      expect(integrationOnly.length).toBeGreaterThan(0);
      for (const name of integrationOnly) {
        expect(result.components!.schemas).not.toHaveProperty(name);
      }
    });

    it('no deja referencias colgando: todo esquema referenciado existe', () => {
      for (const name of findSchemaRefs(result)) {
        expect(result.components!.schemas).toHaveProperty(name);
      }
    });

    it('quita el esquema de seguridad X-API-Key de integración y conserva JWT y x-api-key', () => {
      expect(Object.keys(result.components!.securitySchemes!).sort()).toEqual([
        'access-token',
        'x-api-key',
      ]);
    });

    it('ninguna operación conserva un tag de la API de integración', () => {
      const tags = Object.values(result.paths).flatMap((pathItem) =>
        Object.values(pathItem).flatMap(
          (operation: { tags?: string[] }) => operation?.tags ?? [],
        ),
      );
      expect(tags).not.toContain(INTEGRATION_DOCUMENTS_TAG);
    });

    it('no modifica el documento de entrada', () => {
      expect(JSON.stringify(general)).toBe(generalSnapshot);
    });
  });

  describe('casos límite', () => {
    const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
    const ok = (name: string) => ({
      '200': {
        description: 'ok',
        content: { 'application/json': { schema: ref(name) } },
      },
    });

    function documentWith(
      internalSecurity: OpenAPIObject['security'],
    ): OpenAPIObject {
      return {
        openapi: '3.0.0',
        info: { title: 'Prueba', version: '1.0' },
        tags: [{ name: INTEGRATION_DOCUMENTS_TAG }, { name: 'Interno' }],
        paths: {
          '/api/v1/integration/documents': {
            get: {
              tags: [INTEGRATION_DOCUMENTS_TAG],
              security: [{ [INTEGRATION_API_KEY_SECURITY]: [] }],
              responses: ok('IntegrationList'),
            },
          },
          '/api/v1/internal': {
            get: {
              tags: ['Interno'],
              security: internalSecurity,
              responses: ok('Shared'),
            },
          },
        },
        components: {
          securitySchemes: {
            [INTEGRATION_API_KEY_SECURITY]: INTEGRATION_API_KEY_SECURITY_SCHEME,
          },
          schemas: {
            IntegrationList: {
              type: 'object',
              properties: {
                item: ref('IntegrationItem'),
                shared: ref('Shared'),
              },
            },
            IntegrationItem: { type: 'object' },
            Shared: { type: 'object' },
            Unreferenced: { type: 'object' },
          },
        },
      };
    }

    it('conserva los esquemas compartidos y los que no usaba nadie; quita los exclusivos', () => {
      const result = removeIntegrationOperations(documentWith(undefined));

      expect(Object.keys(result.components!.schemas!).sort()).toEqual([
        'Shared',
        'Unreferenced',
      ]);
    });

    it('quita el tag de integración del listado global y conserva los demás', () => {
      const result = removeIntegrationOperations(documentWith(undefined));

      expect(result.tags).toEqual([{ name: 'Interno' }]);
    });

    it('conserva el esquema de seguridad si otra operación lo sigue declarando', () => {
      const result = removeIntegrationOperations(
        documentWith([{ [INTEGRATION_API_KEY_SECURITY]: [] }]),
      );

      expect(result.components!.securitySchemes).toHaveProperty(
        INTEGRATION_API_KEY_SECURITY,
      );
    });
  });
});
