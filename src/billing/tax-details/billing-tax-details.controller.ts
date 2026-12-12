import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Put,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentAuthorization } from 'src/authorization/decorators/current-authorization.decorator';
import { RequirePermission } from 'src/authorization/decorators/require-permission.decorator';
import type { AuthorizationContext } from 'src/authorization/interfaces/authorization-context.interface';
import { BaseResponse } from 'src/interfaces/api-response.dto';
import { ACTION_KEY_ENUM } from 'src/roles/enums/action-key.enum';
import { RESOURCE_KEY_ENUM } from 'src/roles/enums/resource-key.enum';
import {
  toBillingTaxDetailsResponse,
  type BillingTaxDetailsResponse,
} from './billing-tax-details-response.interface';
import { CreateBillingTaxDetailsUseCase } from './create-billing-tax-details.use-case';
import {
  ApiCreateBillingTaxDetails,
  ApiGetBillingTaxDetails,
  ApiReplaceBillingTaxDetails,
} from './docs/api-billing-tax-details.docs';
import { BillingTaxDetailsDto } from './dto/billing-tax-details.dto';
import { GetBillingTaxDetailsUseCase } from './get-billing-tax-details.use-case';
import { ReplaceBillingTaxDetailsUseCase } from './replace-billing-tax-details.use-case';

/**
 * Datos fiscales de la cuenta activa: consultarlos, crearlos y reemplazarlos.
 *
 * La autorización es la del resto del sistema: `JwtAuthGuard` autentica y `PermissionsGuard`,
 * con lo que declara `@RequirePermission`, comprueba que la cuenta de `X-Account-Id` sea una
 * membresía activa del usuario (en una cuenta personal, que sea suya; en una organización, que
 * tenga membresía y el permiso en ella). El perfil de facturación se resuelve de ese contexto ya
 * autorizado (`@CurrentAuthorization()`), nunca de algo que mande el cliente en el cuerpo: así
 * una cuenta no puede alcanzar los datos de otra, exista o no.
 *
 * Cuentas personales y organizaciones usan las mismas rutas; cada perfil tiene su propio registro.
 */
@ApiTags('Billing')
@Controller('billing/tax-details')
export class BillingTaxDetailsController {
  constructor(
    private readonly getBillingTaxDetails: GetBillingTaxDetailsUseCase,
    private readonly createBillingTaxDetails: CreateBillingTaxDetailsUseCase,
    private readonly replaceBillingTaxDetails: ReplaceBillingTaxDetailsUseCase,
  ) {}

  /**
   * `GET /api/v1/billing/tax-details`: datos fiscales de la cuenta activa.
   *
   * @param authorization - Contexto autorizado de la cuenta activa (`BILLING.READ`).
   * @returns Los datos fiscales del perfil.
   *
   * @throws {UnauthorizedException} (401) Sin sesión.
   * @throws {ForbiddenException} (403) Sin `X-Account-Id`, sin membresía activa o sin `BILLING.READ`.
   * @throws {BillingTaxDetailsNotFoundException} (404) Si no se han capturado.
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
    @CurrentAuthorization() authorization: AuthorizationContext,
  ): Promise<BaseResponse<BillingTaxDetailsResponse>> {
    return {
      success: true,
      message: 'Datos fiscales obtenidos correctamente',
      data: toBillingTaxDetailsResponse(
        await this.getBillingTaxDetails.execute(authorization),
      ),
    };
  }

  /**
   * `POST /api/v1/billing/tax-details`: crea los datos fiscales de la cuenta activa.
   *
   * @param authorization - Contexto autorizado de la cuenta activa (`BILLING.MANAGE`).
   * @param dto - Los seis campos fiscales, todos obligatorios.
   * @returns Los datos fiscales creados (201).
   *
   * @throws {BadRequestException} (400) Si falta un campo o no es texto (DTO).
   * @throws {InvalidBillingTaxDetailsException} (400) RFC, código postal o combinación de
   *   catálogos inválidos.
   * @throws {UnauthorizedException} (401) Sin sesión.
   * @throws {ForbiddenException} (403) Sin `X-Account-Id`, sin membresía activa o sin `BILLING.MANAGE`.
   * @throws {BillingTaxDetailsAlreadyExistsException} (409) Si el perfil ya tiene un registro.
   *
   * @example
   * ```ts
   * // POST /api/v1/billing/tax-details
   * // X-Account-Id: <cuenta>
   * // { "legalName": "ACME SA DE CV", "taxId": "ACM800101AB1", "personType": "LEGAL_PERSON",
   * //   "invoiceUsageCode": "G03", "taxRegimeCode": "601", "taxPostalCode": "06600" }
   * ```
   */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiCreateBillingTaxDetails()
  @RequirePermission(RESOURCE_KEY_ENUM.BILLING, ACTION_KEY_ENUM.MANAGE)
  async create(
    @CurrentAuthorization() authorization: AuthorizationContext,
    @Body() dto: BillingTaxDetailsDto,
  ): Promise<BaseResponse<BillingTaxDetailsResponse>> {
    return {
      success: true,
      message: 'Datos fiscales guardados correctamente',
      data: toBillingTaxDetailsResponse(
        await this.createBillingTaxDetails.execute(authorization, dto),
      ),
    };
  }

  /**
   * `PUT /api/v1/billing/tax-details`: reemplaza los datos fiscales existentes de la cuenta activa.
   *
   * @param authorization - Contexto autorizado de la cuenta activa (`BILLING.MANAGE`).
   * @param dto - Los seis campos fiscales, todos obligatorios.
   * @returns Los datos fiscales tal como quedaron, con `updatedAt` renovado.
   *
   * @throws {BadRequestException} (400) Si falta un campo o no es texto (DTO).
   * @throws {InvalidBillingTaxDetailsException} (400) RFC, código postal o combinación de
   *   catálogos inválidos.
   * @throws {UnauthorizedException} (401) Sin sesión.
   * @throws {ForbiddenException} (403) Sin `X-Account-Id`, sin membresía activa o sin `BILLING.MANAGE`.
   * @throws {BillingTaxDetailsNotFoundException} (404) Si no hay registro que reemplazar.
   *
   * @example
   * ```ts
   * // PUT /api/v1/billing/tax-details
   * // X-Account-Id: <cuenta>
   * // { ...los seis campos }
   * ```
   */
  @Put()
  @ApiReplaceBillingTaxDetails()
  @RequirePermission(RESOURCE_KEY_ENUM.BILLING, ACTION_KEY_ENUM.MANAGE)
  async replace(
    @CurrentAuthorization() authorization: AuthorizationContext,
    @Body() dto: BillingTaxDetailsDto,
  ): Promise<BaseResponse<BillingTaxDetailsResponse>> {
    return {
      success: true,
      message: 'Datos fiscales actualizados correctamente',
      data: toBillingTaxDetailsResponse(
        await this.replaceBillingTaxDetails.execute(authorization, dto),
      ),
    };
  }
}
