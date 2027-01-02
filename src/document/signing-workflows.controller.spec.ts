import { Reflector } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import { HttpStatus, RequestMethod } from '@nestjs/common';
import {
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';

import { SigningWorkflowsController } from './signing-workflows.controller';
import { CreateDocumentSignatureFlowUseCase } from './applications/create-document-signature-flow.use-case';
import { GetDocumentUseCase } from './applications/get-document.use-case';
import { SignDocumentUseCase } from './applications/sign-document.use-case';
import { RejectDocumentUseCase } from './applications/reject-document.use-case';
import { JwtPayload } from 'src/auth/interfaces/jwt-payload.interface';
import { AuthorizationContext } from 'src/authorization/interfaces/authorization-context.interface';
import { REQUIRED_PERMISSION_METADATA } from 'src/authorization/constants/permission-metadata.constant';
import { ACTION_KEY_ENUM } from 'src/roles/enums/action-key.enum';
import { PERMISSION_SCOPE_ENUM } from 'src/roles/enums/permission-scope.enum';
import { RESOURCE_KEY_ENUM } from 'src/roles/enums/resource-key.enum';
import { MetricsModule } from 'src/metrics/metrics.module';

type Mocked = { execute: jest.Mock };

const USE_CASES = [
  CreateDocumentSignatureFlowUseCase,
  GetDocumentUseCase,
  SignDocumentUseCase,
  RejectDocumentUseCase,
];

/**
 * Historia "Renombrar endpoints del flujo de firma": las cuatro rutas de `/signing-workflows`
 * delegan en los mismos casos de uso que las de `/document` y `/documents/signatures` a las que
 * reemplazan, con los mismos argumentos. El `workflowId` es el id del documento.
 */
describe('SigningWorkflowsController', () => {
  let controller: SigningWorkflowsController;
  let module: TestingModule;

  const useCase = (token: unknown) => module.get(token as never) as Mocked;

  const user: JwtPayload = {
    sub: 'user-1',
    email: 'juan@empresa.com',
    roles: ['signer'],
    nationalId: 'PELJ850101HDFRNN08',
    jti: 'jti-1',
  };

  /** Contexto que `PermissionsGuard` habría dejado en la petición para cada acción. */
  const authorization = (action: ACTION_KEY_ENUM): AuthorizationContext => ({
    userId: 'user-1',
    organizationId: 'org-1',
    accountId: 'account-1',
    roleId: 'role-1',
    resource: RESOURCE_KEY_ENUM.DOCUMENT,
    action,
    scopes: [PERMISSION_SCOPE_ENUM.OWN, PERMISSION_SCOPE_ENUM.SELF],
  });

  beforeEach(async () => {
    module = await Test.createTestingModule({
      imports: [MetricsModule.register({ enabled: false, path: '/metrics' })],
      controllers: [SigningWorkflowsController],
      providers: USE_CASES.map((provide) => ({
        provide,
        useValue: { execute: jest.fn() },
      })),
    }).compile();

    controller = module.get<SigningWorkflowsController>(
      SigningWorkflowsController,
    );
  });

  it('create delega en CreateDocumentSignatureFlowUseCase con el usuario, la cuenta, el archivo y la IP', async () => {
    const dto = { documentData: {}, collaborators: [] } as any;
    const file = { originalname: 'contrato.pdf' } as Express.Multer.File;

    await controller.create(user, 'account-1', dto, file, '127.0.0.1');

    expect(
      useCase(CreateDocumentSignatureFlowUseCase).execute,
    ).toHaveBeenCalledWith('user-1', 'account-1', dto, file, '127.0.0.1');
  });

  /**
   * El controller ya no le pasa el `userId` suelto: le pasa el contexto entero que dejó
   * `PermissionsGuard`, que además del usuario trae los alcances con los que la Policy decidirá
   * si ESTE documento es visible.
   */
  it('findOne delega en GetDocumentUseCase el documento y el contexto autorizado', () => {
    controller.findOne('doc-1', authorization(ACTION_KEY_ENUM.READ));

    expect(useCase(GetDocumentUseCase).execute).toHaveBeenCalledWith({
      documentId: 'doc-1',
      authorization: authorization(ACTION_KEY_ENUM.READ),
    });
  });

  /**
   * El controller aplana los arreglos de multer: el caso de uso recibe "la llave" y "el
   * certificado", no la forma que impone el multipart.
   */
  it('sign aplana los archivos de e.firma y pasa la geolocalizacion del DTO y la IP de la peticion', () => {
    const keyFile = { originalname: 'clave.key' } as Express.Multer.File;
    const cerFile = { originalname: 'cert.cer' } as Express.Multer.File;
    const geolocation = { latitude: 19.4326, longitude: -99.1332 } as any;

    controller.sign(
      user,
      'doc-1',
      { password: 'secreto', geolocation } as any,
      {
        key: [keyFile],
        cer: [cerFile],
      },
      authorization(ACTION_KEY_ENUM.SIGN),
      '10.0.0.7',
      'Mozilla/5.0',
    );

    expect(useCase(SignDocumentUseCase).execute).toHaveBeenCalledWith(
      'doc-1',
      'user-1',
      { password: 'secreto', keyFile, cerFile },
      geolocation,
      authorization(ACTION_KEY_ENUM.SIGN),
      '10.0.0.7',
      'Mozilla/5.0',
    );
  });

  it('sign tolera una firma simple, sin archivos ni contrasena', () => {
    controller.sign(
      user,
      'doc-1',
      {} as any,
      {},
      authorization(ACTION_KEY_ENUM.SIGN),
      undefined as unknown as string,
      undefined,
    );

    expect(useCase(SignDocumentUseCase).execute).toHaveBeenCalledWith(
      'doc-1',
      'user-1',
      { password: undefined, keyFile: undefined, cerFile: undefined },
      undefined,
      authorization(ACTION_KEY_ENUM.SIGN),
      null,
      null,
    );
  });

  it('decline pasa solo el motivo del body al caso de uso de rechazo', () => {
    controller.decline(user, 'doc-1', { reason: 'No estoy de acuerdo' } as any);

    expect(useCase(RejectDocumentUseCase).execute).toHaveBeenCalledWith(
      'doc-1',
      'user-1',
      'No estoy de acuerdo',
    );
  });

  /**
   * Las rutas y los verbos son el contrato de la historia; los permisos y el código de respuesta
   * son los de las rutas anteriores. Firmar y rechazar pasan de PATCH a POST, pero siguen
   * respondiendo 200 (no el 201 que Nest le pone por omisión a un POST).
   */
  describe('contrato HTTP', () => {
    const reflector = new Reflector();
    const handler = (name: keyof SigningWorkflowsController) =>
      SigningWorkflowsController.prototype[name] as (...args: never) => unknown;

    it('monta el recurso en /signing-workflows', () => {
      expect(
        Reflect.getMetadata(PATH_METADATA, SigningWorkflowsController),
      ).toBe('signing-workflows');
    });

    it.each([
      ['create', RequestMethod.POST, '/', ACTION_KEY_ENUM.CREATE, undefined],
      [
        'findOne',
        RequestMethod.GET,
        ':workflowId',
        ACTION_KEY_ENUM.READ,
        undefined,
      ],
      [
        'sign',
        RequestMethod.POST,
        ':workflowId/sign',
        ACTION_KEY_ENUM.SIGN,
        HttpStatus.OK,
      ],
      [
        'decline',
        RequestMethod.POST,
        ':workflowId/decline',
        undefined,
        HttpStatus.OK,
      ],
    ] as const)(
      '%s: método %s en %s, permiso %s y código %s',
      (name, method, path, action, httpCode) => {
        expect(Reflect.getMetadata(METHOD_METADATA, handler(name))).toBe(
          method,
        );
        expect(Reflect.getMetadata(PATH_METADATA, handler(name))).toBe(path);
        expect(
          reflector.get(REQUIRED_PERMISSION_METADATA, handler(name)),
        ).toEqual(
          action ? { resource: RESOURCE_KEY_ENUM.DOCUMENT, action } : undefined,
        );
        expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler(name))).toBe(
          httpCode,
        );
      },
    );
  });
});
