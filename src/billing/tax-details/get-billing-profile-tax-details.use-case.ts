import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BillingTaxDetailsNotFoundException } from '../exceptions/billing.exceptions';
import { BillingTaxDetailsEntity } from './billing-tax-details.entity';
import {
  toBillingTaxDetailsResponse,
  type InternalBillingTaxDetailsResponse,
} from './billing-tax-details-response.interface';

/**
 * Consulta interna de los datos fiscales de un perfil de facturación, para emitir su factura.
 *
 * Sin comprobación de membresía: la llama el equipo interno con `INTERNAL_PLATFORM_API_KEY`, no
 * un usuario del cliente.
 */
@Injectable()
export class GetBillingProfileTaxDetailsUseCase {
  constructor(
    @InjectRepository(BillingTaxDetailsEntity)
    private readonly taxDetailsRepository: Repository<BillingTaxDetailsEntity>,
  ) {}

  /**
   * Devuelve los datos fiscales del perfil junto con su propietario (cuenta personal u
   * organización).
   *
   * @param billingProfileId - Id del perfil de facturación (uuid).
   * @returns Los datos fiscales y el propietario del perfil.
   *
   * @throws {BillingTaxDetailsNotFoundException} (404) Si el perfil no existe o no tiene datos
   *   fiscales capturados.
   *
   * @example
   * ```ts
   * const details = await useCase.execute('0b8f…');
   * details.organizationId; // 'org-1' si el perfil es de una organización
   * ```
   */
  async execute(
    billingProfileId: string,
  ): Promise<InternalBillingTaxDetailsResponse> {
    const taxDetails = await this.taxDetailsRepository.findOne({
      where: { billingProfileId },
      relations: { billingProfile: true },
    });
    if (!taxDetails) {
      throw new BillingTaxDetailsNotFoundException(billingProfileId);
    }

    return {
      ...toBillingTaxDetailsResponse(taxDetails),
      personalAccountId: taxDetails.billingProfile.personalAccountId,
      organizationId: taxDetails.billingProfile.organizationId,
    };
  }
}
