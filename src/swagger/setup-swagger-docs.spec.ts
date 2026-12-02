import {
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  INestApplication,
  Module,
  UseGuards,
} from '@nestjs/common';
import { ApiOkResponse, ApiProperty, ApiSecurity } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';

import { applyGlobalApiPrefix } from 'src/common/constants/api-prefix.constants';
import { INTEGRATION_API_KEY_SECURITY } from 'src/document/integration/docs/api-integration-documents-common.docs';
import { INTEGRATION_SWAGGER_ENV } from 'src/document/integration/openapi/integration-swagger';

import { setupSwaggerDocs } from './setup-swagger-docs';

/** Respuesta que sólo usa la API de integración de prueba. */
class FakeIntegrationStatusDto {
  @ApiProperty()
  status: string;
}

/** Respuesta de la ruta interna de prueba. */
class FakeInternalStatusDto {
  @ApiProperty()
  status: string;
}

/** Imita la API key de integración: sin `X-API-Key: valid` responde 403. */
class FakeIntegrationApiKeyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, string> }>();
    return request.headers['x-api-key'] === 'valid';
  }
}

@ApiSecurity(INTEGRATION_API_KEY_SECURITY)
@UseGuards(FakeIntegrationApiKeyGuard)
@Controller('integration/status')
class FakeIntegrationController {
  @Get()
  @ApiOkResponse({ type: FakeIntegrationStatusDto })
  status(): FakeIntegrationStatusDto {
    return { status: 'integration-ok' };
  }
}

@Controller('internal/status')
class FakeInternalController {
  @Get()
  @ApiOkResponse({ type: FakeInternalStatusDto })
  status(): FakeInternalStatusDto {
    return { status: 'internal-ok' };
  }
}

@Module({ controllers: [FakeIntegrationController, FakeInternalController] })
class FakeApiModule {}

/**
 * Levanta una app mínima con el Swagger montado por `setupSwaggerDocs` y el entorno indicado.
 *
 * @param env - Variables de entorno que recibe `setupSwaggerDocs`.
 * @returns La app iniciada, el resultado de `setupSwaggerDocs` y los mensajes del logger.
 *
 * @example
 * ```ts
 * const { app } = await bootWith({ ENABLE_INTEGRATION_SWAGGER: 'true' });
 * ```
 */
async function bootWith(env: NodeJS.ProcessEnv) {
  const moduleRef = await Test.createTestingModule({
    imports: [FakeApiModule],
  }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  applyGlobalApiPrefix(app);
  const logger = { log: jest.fn(), warn: jest.fn() };
  const result = setupSwaggerDocs(app, {
    modules: [FakeApiModule],
    env,
    logger,
  });
  await app.init();
  return { app, result, logger };
}

const INTEGRATION_DOC_ROUTES = [
  '/api/v1/integration/docs',
  '/api/v1/integration/docs-json',
  '/api/v1/integration/docs-yaml',
];

describe('setupSwaggerDocs', () => {
  describe.each([
    ['sin la variable', {}],
    [
      'con ENABLE_INTEGRATION_SWAGGER=false',
      { [INTEGRATION_SWAGGER_ENV]: 'false' },
    ],
  ])('documentación de integración desactivada (%s)', (_case, env) => {
    let app: INestApplication;
    let result: { integrationDocsEnabled: boolean };

    beforeAll(async () => {
      ({ app, result } = await bootWith(env));
    });

    afterAll(async () => {
      await app?.close();
    });

    it('lo informa', () => {
      expect(result).toEqual({ integrationDocsEnabled: false });
    });

    it.each(INTEGRATION_DOC_ROUTES)('%s responde 404', async (route) => {
      await request(app.getHttpServer()).get(route).expect(404);
    });

    it('el Swagger general sigue publicado, con el resto de las operaciones', async () => {
      await request(app.getHttpServer()).get('/api/v1/docs').expect(200);
      const { body } = await request(app.getHttpServer())
        .get('/api/v1/docs-json')
        .expect(200);

      expect(Object.keys(body.paths)).toEqual(['/api/v1/internal/status']);
      expect(body.components.schemas).toHaveProperty('FakeInternalStatusDto');
    });

    it('ni el JSON ni el YAML del Swagger general mencionan la API de integración', async () => {
      const json = await request(app.getHttpServer())
        .get('/api/v1/docs-json')
        .expect(200);
      const yaml = await request(app.getHttpServer())
        .get('/api/v1/docs-yaml')
        .expect(200);

      for (const text of [JSON.stringify(json.body), yaml.text]) {
        expect(text).not.toContain('/api/v1/integration/');
        expect(text).not.toContain('FakeIntegrationStatusDto');
        expect(text).not.toContain(INTEGRATION_API_KEY_SECURITY);
      }
    });

    it('los endpoints de integración siguen funcionando con su guard', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/integration/status')
        .expect(403);
      const { body } = await request(app.getHttpServer())
        .get('/api/v1/integration/status')
        .set('X-API-Key', 'valid')
        .expect(200);
      expect(body).toEqual({ status: 'integration-ok' });
    });
  });

  describe('documentación de integración activada (ENABLE_INTEGRATION_SWAGGER=true)', () => {
    let app: INestApplication;
    let result: { integrationDocsEnabled: boolean };

    beforeAll(async () => {
      ({ app, result } = await bootWith({ [INTEGRATION_SWAGGER_ENV]: 'true' }));
    });

    afterAll(async () => {
      await app?.close();
    });

    it('lo informa', () => {
      expect(result).toEqual({ integrationDocsEnabled: true });
    });

    it.each(INTEGRATION_DOC_ROUTES)('%s responde 200', async (route) => {
      await request(app.getHttpServer()).get(route).expect(200);
    });

    it('el contrato de integración trae sólo sus rutas y su esquema de seguridad', async () => {
      const { body } = await request(app.getHttpServer())
        .get('/api/v1/integration/docs-json')
        .expect(200);

      expect(body.info.title).toBe('Firmalo Integration API');
      expect(Object.keys(body.paths)).toEqual(['/api/v1/integration/status']);
      expect(Object.keys(body.components.securitySchemes)).toEqual([
        INTEGRATION_API_KEY_SECURITY,
      ]);
    });

    it('el Swagger general incluye también las operaciones de integración', async () => {
      const { body } = await request(app.getHttpServer())
        .get('/api/v1/docs-json')
        .expect(200);

      expect(Object.keys(body.paths).sort()).toEqual([
        '/api/v1/integration/status',
        '/api/v1/internal/status',
      ]);
      expect(body.components.securitySchemes).toHaveProperty(
        INTEGRATION_API_KEY_SECURITY,
      );
    });

    it('los endpoints de integración siguen funcionando con su guard', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/integration/status')
        .expect(403);
      await request(app.getHttpServer())
        .get('/api/v1/integration/status')
        .set('X-API-Key', 'valid')
        .expect(200);
    });
  });

  it('avisa si la variable trae un valor que no es true ni false, y la deja desactivada', async () => {
    const { app, result, logger } = await bootWith({
      [INTEGRATION_SWAGGER_ENV]: 'yes',
    });
    try {
      expect(result.integrationDocsEnabled).toBe(false);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining(`${INTEGRATION_SWAGGER_ENV}=«yes»`),
      );
      await request(app.getHttpServer())
        .get('/api/v1/integration/docs-json')
        .expect(404);
    } finally {
      await app.close();
    }
  });
});
