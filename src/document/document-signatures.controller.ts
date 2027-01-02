import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

import { GetDocumentApproversUseCase } from './applications/get-document-approvers.use-case';

import { RequirePermission } from 'src/authorization/decorators/require-permission.decorator';
import { CurrentAuthorization } from 'src/authorization/decorators/current-authorization.decorator';
import { AuthorizationContext } from 'src/authorization/interfaces/authorization-context.interface';
import { RESOURCE_KEY_ENUM } from 'src/roles/enums/resource-key.enum';
import { ACTION_KEY_ENUM } from 'src/roles/enums/action-key.enum';

// Docs
import { ApiGetDocumentApprovers } from './docs/api-get-document-approvers.docs';

@ApiTags('Document')
@ApiBearerAuth('access-token')
@Controller('documents')
export class DocumentSignaturesController {
  constructor(
    private readonly getDocumentApprovers: GetDocumentApproversUseCase,
  ) {}

  /**
   * Aprobadores elegibles para "Requiere aprobación". Pide `DOCUMENT.CREATE` y no `MEMBER.READ`:
   * quien puede crear el documento tiene que poder configurarlo completo, sin que eso le abra el
   * listado de miembros (ver `GetDocumentApproversUseCase`).
   */
  @Get('approvers')
  @ApiGetDocumentApprovers()
  @RequirePermission(RESOURCE_KEY_ENUM.DOCUMENT, ACTION_KEY_ENUM.CREATE)
  findApprovers(@CurrentAuthorization() authorization: AuthorizationContext) {
    return this.getDocumentApprovers.execute(authorization);
  }
}
