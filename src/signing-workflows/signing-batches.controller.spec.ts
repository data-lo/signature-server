import {
  INestApplication,
  Module,
  NotImplementedException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import * as request from 'supertest';

import { AccountMemberService } from 'src/account/account-member.service';
import { AccountModule } from 'src/account/account.module';
import { BillingModule } from 'src/billing/billing.module';
import { AssertBiometricCreditsAvailableUseCase } from 'src/billing/credits/assert-biometric-credits-available.use-case';
import { AssertPlanActionUseCase } from 'src/billing/entitlements/assert-plan-action.use-case';
import { BillingEntitlementsModule } from 'src/billing/entitlements/billing-entitlements.module';
import { DirectoryCollaboratorsService } from 'src/directory/directory-collaborators.service';
import { DirectoryModule } from 'src/directory/directory.module';
import { DocumentReviewerModule } from 'src/document/services/document-reviewer.module';
import { DocumentReviewerService } from 'src/document/services/document-reviewer.service';

import { SigningBatchesController } from './signing-batches.controller';
import { SigningWorkflowsModule } from './signing-workflows.module';
import { SIGNING_BATCHES_NOT_IMPLEMENTED_MESSAGE } from './docs/not-implemented-response.dto';

const BATCH_ID = '2be3b9d7-4c5d-4e6f-8a9b-0c1d2e3f4a5b';

@Module({
  providers: [
    { provide: AccountMemberService, useValue: {} },
    { provide: AssertPlanActionUseCase, useValue: {} },
    { provide: AssertBiometricCreditsAvailableUseCase, useValue: {} },
    { provide: DocumentReviewerService, useValue: {} },
    { provide: DirectoryCollaboratorsService, useValue: {} },
  ],
  exports: [
    AccountMemberService,
    AssertPlanActionUseCase,
    AssertBiometricCreditsAvailableUseCase,
    DocumentReviewerService,
    DirectoryCollaboratorsService,
  ],
})
class SigningWorkflowDependenciesStubModule {}

/**
 * Historia "Crear las rutas para firma por lotes": las dos rutas existen y responden 501 de forma
 * explícita mientras no haya casos de uso, y la API las documenta así.
 *
 * Se monta sólo `SigningWorkflowsModule`, con sus dependencias externas sustituidas por dobles
 * (las de creación de flujos necesitan base de datos), sin los guards globales: la autenticación es la misma
 * de todas las rutas del dashboard y no es lo que esta historia cambia.
 */
describe('SigningBatchesController', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [SigningWorkflowsModule],
    })
      .overrideModule(AccountModule)
      .useModule(SigningWorkflowDependenciesStubModule)
      .overrideModule(BillingEntitlementsModule)
      .useModule(SigningWorkflowDependenciesStubModule)
      .overrideModule(BillingModule)
      .useModule(SigningWorkflowDependenciesStubModule)
      .overrideModule(DocumentReviewerModule)
      .useModule(SigningWorkflowDependenciesStubModule)
      .overrideModule(DirectoryModule)
      .useModule(SigningWorkflowDependenciesStubModule)
      .compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const notImplemented = {
    statusCode: 501,
    message: SIGNING_BATCHES_NOT_IMPLEMENTED_MESSAGE,
    error: 'Not Implemented',
  };

  it('POST /signing-batches responde 501 Not Implemented', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/signing-batches')
      .send({ documentIds: [BATCH_ID] })
      .expect(501);

    expect(response.body).toEqual(notImplemented);
  });

  it('GET /signing-batches/:batchId responde 501 Not Implemented', async () => {
    const response = await request(app.getHttpServer())
      .get(`/api/v1/signing-batches/${BATCH_ID}`)
      .expect(501);

    expect(response.body).toEqual(notImplemented);
  });

  it('no expone otras operaciones bajo /signing-batches', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/signing-batches')
      .expect(404);
    await request(app.getHttpServer())
      .delete(`/api/v1/signing-batches/${BATCH_ID}`)
      .expect(404);
  });

  it('los handlers lanzan NotImplementedException, no devuelven una respuesta vacía', () => {
    const controller = app.get(SigningBatchesController);

    expect(() => controller.create()).toThrow(NotImplementedException);
    expect(() => controller.findOne()).toThrow(NotImplementedException);
  });

  /**
   * Lo que publica el Swagger general: las dos operaciones, su parámetro y el 501 provisional
   * como la respuesta documentada.
   */
  it('documenta las dos rutas con su respuesta provisional', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().build(),
      { include: [SigningWorkflowsModule] },
    );

    const create = document.paths['/api/v1/signing-batches']?.post;
    const findOne = document.paths['/api/v1/signing-batches/{batchId}']?.get;

    expect(Object.keys(document.paths).sort()).toEqual([
      '/api/v1/signing-batches',
      '/api/v1/signing-batches/{batchId}',
    ]);
    for (const operation of [create, findOne]) {
      expect(operation?.tags).toEqual(['Signing Batches']);
      expect(operation?.summary).toMatch(/aún no implementado/);
      expect(Object.keys(operation?.responses ?? {}).sort()).toEqual([
        '401',
        '501',
      ]);
    }
    expect(findOne?.parameters).toEqual([
      expect.objectContaining({
        name: 'batchId',
        in: 'path',
        schema: expect.objectContaining({ format: 'uuid' }),
      }),
    ]);
  });
});
