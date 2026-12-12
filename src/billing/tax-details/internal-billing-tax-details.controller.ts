import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { InternalPlatformAuth } from 'src/auth/decorators/internal-platform-auth.decorator';
import { BaseResponse } from 'src/interfaces/api-response.dto';
import type { InternalBillingTaxDetailsResponse } from './billing-tax-details-response.interface';
import { GetBillingProfileTaxDetailsUseCase } from './get-billing-profile-tax-details.use-case';

/**
 * Consulta interna de los datos fiscales, para que el equipo interno emita las facturas a mano.
 *
 * - `@InternalPlatformAuth()`: sólo `INTERNAL_PLATFORM_API_KEY` en `x-api-key`. Ningún usuario de
 *   un cliente puede leer por aquí los datos fiscales de otro.
 * - `@ApiExcludeController()`: no se publica en Swagger.
 *
 * Se busca por perfil de facturación porque es la llave que ya usa el resto de la operación
 * interna (por ejemplo, el alta manual de periodos facturados).
 */
@ApiExcludeController()
@InternalPlatformAuth()
@Controller('platform/billing-profiles/:billingProfileId/tax-details')
export class InternalBillingTaxDetailsController {
  constructor(
    private readonly getBillingProfileTaxDetails: GetBillingProfileTaxDetailsUseCase,
  ) {}

  /**
   * `GET /api/v1/platform/billing-profiles/:billingProfileId/tax-details`.
   *
   * @param billingProfileId - Id del perfil de facturación (uuid).
   * @returns Los datos fiscales del perfil y su propietario (cuenta personal u organización).
   *
   * @throws {BadRequestException} (400) Si `billingProfileId` no es un uuid.
   * @throws {UnauthorizedException} (401) Sin `INTERNAL_PLATFORM_API_KEY` válida.
   * @throws {BillingTaxDetailsNotFoundException} (404) Si el perfil no tiene datos fiscales.
   *
   * @example
   * ```ts
   * // GET /api/v1/platform/billing-profiles/0b8f4c2a-91d3-4f6e-8a57-3c2e1d9b7f10/tax-details
   * // x-api-key: <INTERNAL_PLATFORM_API_KEY>
   * ```
   */
  @Get()
  async find(
    @Param('billingProfileId', new ParseUUIDPipe()) billingProfileId: string,
  ): Promise<BaseResponse<InternalBillingTaxDetailsResponse>> {
    return {
      success: true,
      message: 'Datos fiscales obtenidos correctamente',
      data: await this.getBillingProfileTaxDetails.execute(billingProfileId),
    };
  }
}
