import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ActiveAccountId } from 'src/auth/decorators/active-account-id.decorator';
import { CurrentUser } from 'src/auth/decorators/current-user.decorator';
import { JwtPayload } from 'src/auth/interfaces/jwt-payload.interface';
import { RequirePermission } from 'src/authorization/decorators/require-permission.decorator';
import { BaseResponse } from 'src/interfaces/api-response.dto';
import { ACTION_KEY_ENUM } from 'src/roles/enums/action-key.enum';
import { RESOURCE_KEY_ENUM } from 'src/roles/enums/resource-key.enum';
import {
  toBillingTaxDetailsResponse,
  type BillingTaxDetailsResponse,
} from './billing-tax-details-response.interface';
import {
  ApiGetBillingTaxDetails,
  ApiUpsertBillingTaxDetails,
} from './docs/api-billing-tax-details.docs';
import { UpsertBillingTaxDetailsDto } from './dto/upsert-billing-tax-details.dto';
import { GetBillingTaxDetailsUseCase } from './get-billing-tax-details.use-case';
import { UpsertBillingTaxDetailsUseCase } from './upsert-billing-tax-details.use-case';

/**
 * Datos fiscales de la cuenta activa, para que el cliente los capture y los consulte.
 *
 * Usa los permisos de facturación que ya existen: leer con `BILLING.READ` y capturar con
 * `BILLING.MANAGE`. En una organización eso deja la captura al OWNER (y a quien se le asigne el
 * permiso), igual que contratar un plan; un MEMBER recibe 403. Además de ese permiso, el caso de
 * uso comprueba que el usuario sea miembro activo de la cuenta del header.
 */
@ApiTags('Billing')
@ApiBearerAuth('access-token')
@Controller('billing/tax-details')
export class BillingTaxDetailsController {
  constructor(
    private readonly getBillingTaxDetails: GetBillingTaxDetailsUseCase,
    private readonly upsertBillingTaxDetails: UpsertBillingTaxDetailsUseCase,
  ) {}

  /**
   * `GET /api/v1/billing/tax-details`: datos fiscales de la cuenta activa.
   *
   * @param user - Usuario autenticado.
   * @param accountId - Cuenta activa (`X-Account-Id`).
   * @returns Los datos fiscales, o `data: null` si no se han capturado.
   *
   * @throws {MissingActiveAccountException} (400) Sin `X-Account-Id`.
   * @throws {ForbiddenException} (403) Sin `BILLING.READ` o sin membresía activa.
   *
   * @example
   * ```ts
   * // GET /api/v1/billing/tax-details
   * // X-Account-Id: <cuenta>
   * ```
   */
  @Get()
  @ApiGetBillingTaxDetails()
  @RequirePermission(RESOURCE_KEY_ENUM.BILLING, ACTION_KEY_ENUM.READ)
  async find(
    @CurrentUser() user: JwtPayload,
    @ActiveAccountId() accountId: string,
  ): Promise<BaseResponse<BillingTaxDetailsResponse | null>> {
    const taxDetails = await this.getBillingTaxDetails.execute({
      userId: user.sub,
      accountId,
    });

    return {
      success: true,
      message: taxDetails
        ? 'Datos fiscales obtenidos correctamente'
        : 'La cuenta todavía no tiene datos fiscales capturados',
      data: taxDetails ? toBillingTaxDetailsResponse(taxDetails) : null,
    };
  }

  /**
   * `PUT /api/v1/billing/tax-details`: crea o reemplaza los datos fiscales de la cuenta activa.
   *
   * @param user - Usuario autenticado.
   * @param accountId - Cuenta activa (`X-Account-Id`).
   * @param dto - Los seis campos fiscales, todos obligatorios.
   * @returns Los datos fiscales guardados.
   *
   * @throws {BadRequestException} (400) Si falta un campo o no es texto (DTO).
   * @throws {InvalidBillingTaxDetailsException} (400) RFC, código postal o combinación de
   *   catálogos inválidos.
   * @throws {MissingActiveAccountException} (400) Sin `X-Account-Id`.
   * @throws {ForbiddenException} (403) Sin `BILLING.MANAGE` o sin membresía activa.
   *
   * @example
   * ```ts
   * // PUT /api/v1/billing/tax-details
   * // X-Account-Id: <cuenta>
   * // { "legalName": "ACME SA DE CV", "taxId": "ACM800101AB1", "personType": "LEGAL_PERSON",
   * //   "invoicePurpose": "G03", "taxRegimeCode": "601", "taxPostalCode": "06600" }
   * ```
   */
  @Put()
  @ApiUpsertBillingTaxDetails()
  @RequirePermission(RESOURCE_KEY_ENUM.BILLING, ACTION_KEY_ENUM.MANAGE)
  async upsert(
    @CurrentUser() user: JwtPayload,
    @ActiveAccountId() accountId: string,
    @Body() dto: UpsertBillingTaxDetailsDto,
  ): Promise<BaseResponse<BillingTaxDetailsResponse>> {
    const { taxDetails, created } = await this.upsertBillingTaxDetails.execute({
      userId: user.sub,
      accountId,
      details: dto,
    });

    return {
      success: true,
      message: created
        ? 'Datos fiscales guardados correctamente'
        : 'Datos fiscales actualizados correctamente',
      data: toBillingTaxDetailsResponse(taxDetails),
    };
  }
}
