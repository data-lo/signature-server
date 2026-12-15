import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UploadedFile,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import {
  FileFieldsInterceptor,
  FileInterceptor,
} from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

// DTOs
import { CreateDocumentSignaturesDto } from './dto/create-document-signatures.dto';
import { SignDocumentDto } from './dto/sign-document.dto';
import { RejectDocumentDto } from './dto/reject-document.dto';

// Use cases
import { CreateDocumentSignatureFlowUseCase } from './applications/create-document-signature-flow.use-case';
import { GetDocumentUseCase } from './applications/get-document.use-case';
import { SignDocumentUseCase } from './applications/sign-document.use-case';
import { RejectDocumentUseCase } from './applications/reject-document.use-case';

// Interceptors and decorators
import { RequestIpInterceptor } from 'src/common/interceptors/request-ip.interceptor';
import { ClientIp } from 'src/common/interceptors/request-ip.decorator';
import { CurrentUser } from 'src/auth/decorators/current-user.decorator';
import { ActiveAccountId } from 'src/auth/decorators/active-account-id.decorator';
import { RequirePermission } from 'src/authorization/decorators/require-permission.decorator';
import { CurrentAuthorization } from 'src/authorization/decorators/current-authorization.decorator';

// Authorization
import { AuthorizationContext } from 'src/authorization/interfaces/authorization-context.interface';
import { RESOURCE_KEY_ENUM } from 'src/roles/enums/resource-key.enum';
import { ACTION_KEY_ENUM } from 'src/roles/enums/action-key.enum';

// Interfaces
import { JwtPayload } from 'src/auth/interfaces/jwt-payload.interface';
import { MAX_UPLOAD_SAFETY_NET_BYTES } from 'src/common/constants/file-upload.constants';

// Docs
import { ApiCreateDocumentSignatureFlow } from './docs/api-create-document-signature-flow.docs';
import { ApiGetDocument } from './docs/api-get-document.docs';
import { ApiSignDocument } from './docs/api-sign-document.docs';
import { ApiRejectDocument } from './docs/api-reject-document.docs';

/**
 * Flujo de firma de un documento, expuesto como recurso propio (`/signing-workflows`).
 *
 * Reemplaza a `POST /documents/signatures`, `GET /document/:id`, `PATCH /document/:id/sign` y
 * `PATCH /document/:id/reject`: mismos casos de uso, mismos permisos, mismos cuerpos y mismas
 * respuestas. Sólo cambian la ruta y, en firmar/rechazar, el verbo (PATCH → POST).
 *
 * No hay entidad ni tabla de "flujo": `workflowId` ES el id del documento.
 */
@ApiTags('Signing Workflows')
@ApiBearerAuth('access-token')
@Controller('signing-workflows')
export class SigningWorkflowsController {
  constructor(
    private readonly createDocumentSignatureFlow: CreateDocumentSignatureFlowUseCase,
    private readonly getDocument: GetDocumentUseCase,
    private readonly signDocument: SignDocumentUseCase,
    private readonly rejectDocument: RejectDocumentUseCase,
  ) {}

  /**
   * Sube el documento y crea su flujo de firma de forma transaccional.
   *
   * Mismo permiso que `POST /document`: sin `@RequirePermission`, `PermissionsGuard` dejaría
   * crear documentos a cualquier miembro activo aunque su rol no tuviera `DOCUMENT.CREATE`.
   *
   * @param user - Usuario autenticado que crea el flujo.
   * @param accountId - Cuenta activa (`X-Account-Id`) a la que queda asociado el documento.
   * @param dto - Configuración del flujo (colaboradores, tipo de firma, coordenadas, etc.).
   * @param file - PDF a firmar, recibido como multipart en el campo `file`.
   * @param ip - IP de origen de la petición, para la auditoría.
   * @returns La misma respuesta que daba `POST /documents/signatures` (201).
   *
   * @throws {BadRequestException} Si el payload o el archivo no son válidos.
   * @throws {ForbiddenException} Si el usuario no pertenece a la cuenta activa.
   *
   * @example
   * // POST /api/v1/signing-workflows (multipart/form-data)
   * await controller.create(user, accountId, dto, file, '203.0.113.7');
   */
  @Post()
  @ApiCreateDocumentSignatureFlow()
  @RequirePermission(RESOURCE_KEY_ENUM.DOCUMENT, ACTION_KEY_ENUM.CREATE)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_UPLOAD_SAFETY_NET_BYTES },
      // Busboy decodifica campos de texto multipart como latin1 por defecto (ver
      // node_modules/busboy/lib/types/multipart.js) — sin esto, cualquier nombre con acento
      // (María, Pérez) llega mojibake y se corrompe también en Postgres. Multer sí reenvía esta
      // opción a Busboy en tiempo de ejecución (ver node_modules/multer/lib/make-middleware.js);
      // el `as` es porque el tipo `MulterOptions` de @types/multer todavía no la declara.
      defParamCharset: 'utf8',
    } as Parameters<typeof FileInterceptor>[1]),
    RequestIpInterceptor,
  )
  create(
    @CurrentUser() user: JwtPayload,
    @ActiveAccountId() accountId: string,
    @Body() dto: CreateDocumentSignaturesDto,
    @UploadedFile() file: Express.Multer.File,
    @ClientIp() ip: string,
  ) {
    return this.createDocumentSignatureFlow.execute(
      user.sub,
      accountId,
      dto,
      file,
      ip,
    );
  }

  /**
   * Detalle del flujo para la pantalla de firma.
   *
   * El guard sólo comprueba que el rol pueda leer documentos; cuáles de ellos lo decide
   * `DocumentAuthorizationPolicy` dentro del caso de uso, con el documento ya cargado y contra
   * los alcances que viajan en el contexto (`OWN`, `ORGANIZATION`).
   *
   * @param workflowId - Id del flujo, que es el id del documento.
   * @param authorization - Contexto de autorización resuelto por `PermissionsGuard`.
   * @returns El mismo detalle que daba `GET /document/:id`.
   *
   * @throws {ForbiddenException} Si el usuario no tiene acceso al documento.
   * @throws {NotFoundException} Si el documento no existe.
   *
   * @example
   * // GET /api/v1/signing-workflows/2be3b9d7-4c5d-4e6f-8a9b-0c1d2e3f4a5b
   * await controller.findOne('2be3b9d7-4c5d-4e6f-8a9b-0c1d2e3f4a5b', authorization);
   */
  @Get(':workflowId')
  @ApiGetDocument()
  @RequirePermission(RESOURCE_KEY_ENUM.DOCUMENT, ACTION_KEY_ENUM.READ)
  findOne(
    @Param('workflowId') workflowId: string,
    @CurrentAuthorization() authorization: AuthorizationContext,
  ) {
    return this.getDocument.execute({ documentId: workflowId, authorization });
  }

  /**
   * Firma el documento en el turno del firmante autenticado (simple o FIEL).
   *
   * Responde 200 y no el 201 que Nest pone por omisión a un POST: la respuesta es la misma que
   * daba `PATCH /document/:id/sign`, código incluido.
   *
   * @param user - Firmante autenticado.
   * @param workflowId - Id del flujo, que es el id del documento.
   * @param dto - Geolocalización (obligatoria) y, en FIEL, la contraseña de la llave.
   * @param files - `.key` y `.cer` de la e.firma, sólo en firma avanzada.
   * @param authorization - Contexto de autorización resuelto por `PermissionsGuard`.
   * @param ipAddress - IP de origen de la petición.
   * @param userAgent - `User-Agent` de la petición, si llegó.
   * @returns El resultado de la firma; `data.documentCompleted` indica si era la última.
   *
   * @throws {BadRequestException} Si falta la geolocalización, el estado no permite firmar o faltan los archivos FIEL.
   * @throws {ForbiddenException} Si no es firmante del documento o no es su turno.
   * @throws {NotFoundException} Si el documento no existe.
   * @throws {UnprocessableEntityException} Si la e.firma no pudo validarse.
   *
   * @example
   * // POST /api/v1/signing-workflows/:workflowId/sign (multipart/form-data)
   * await controller.sign(user, workflowId, dto, { key: [key], cer: [cer] }, authorization, ip, ua);
   */
  @Post(':workflowId/sign')
  @HttpCode(HttpStatus.OK)
  @ApiSignDocument()
  @RequirePermission(RESOURCE_KEY_ENUM.DOCUMENT, ACTION_KEY_ENUM.SIGN)
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'key', maxCount: 1 },
        { name: 'cer', maxCount: 1 },
      ],
      { limits: { fileSize: MAX_UPLOAD_SAFETY_NET_BYTES } },
    ),
  )
  sign(
    @CurrentUser() user: JwtPayload,
    @Param('workflowId') workflowId: string,
    @Body() dto: SignDocumentDto,
    @UploadedFiles()
    files: { key?: Express.Multer.File[]; cer?: Express.Multer.File[] },
    @CurrentAuthorization() authorization: AuthorizationContext,
    @ClientIp() ipAddress: string,
    @Headers('user-agent') userAgent: string | undefined,
  ) {
    return this.signDocument.execute(
      workflowId,
      user.sub,
      {
        password: dto?.password,
        keyFile: files?.key?.[0],
        cerFile: files?.cer?.[0],
      },
      dto?.geolocation,
      authorization,
      ipAddress ?? null,
      userAgent ?? null,
    );
  }

  /**
   * Rechaza el documento con un motivo, en el turno del firmante autenticado.
   *
   * Igual que `sign`, responde 200 como lo hacía `PATCH /document/:id/reject`.
   *
   * @param user - Firmante autenticado.
   * @param workflowId - Id del flujo, que es el id del documento.
   * @param dto - Motivo del rechazo.
   * @returns El mismo resultado que daba `PATCH /document/:id/reject`.
   *
   * @throws {BadRequestException} Si el estado no permite rechazar o el firmante ya respondió.
   * @throws {ForbiddenException} Si no es firmante del documento o no es su turno.
   * @throws {NotFoundException} Si el documento no existe.
   *
   * @example
   * // POST /api/v1/signing-workflows/:workflowId/decline
   * await controller.decline(user, workflowId, { reason: 'Los montos no coinciden' });
   */
  @Post(':workflowId/decline')
  @HttpCode(HttpStatus.OK)
  @ApiRejectDocument()
  decline(
    @CurrentUser() user: JwtPayload,
    @Param('workflowId') workflowId: string,
    @Body() dto: RejectDocumentDto,
  ) {
    return this.rejectDocument.execute(workflowId, user.sub, dto.reason);
  }
}
