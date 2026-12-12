import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { AuthorizationContext } from 'src/authorization/interfaces/authorization-context.interface';
import { BillingTaxDetailsNotFoundException } from '../exceptions/billing.exceptions';
import { BillingOwnerService } from '../profiles/billing-owner.service';
import { toBillingOwnerFromAuthorization } from '../profiles/billing-owner.util';
import { BillingTaxDetailsEntity } from './billing-tax-details.entity';

/**
 * Lee los datos fiscales del perfil de facturación de la cuenta activa autorizada.
 *
 * No crea nada: si la cuenta no tiene perfil, o el perfil no tiene datos fiscales, responde 404.
 */
@Injectable()
export class GetBillingTaxDetailsUseCase {
  constructor(
    private readonly billingOwner: BillingOwnerService,
    @InjectRepository(BillingTaxDetailsEntity)
    private readonly taxDetailsRepository: Repository<BillingTaxDetailsEntity>,
  ) {}

  /**
   * Resuelve el perfil desde el contexto autorizado y devuelve sus datos fiscales.
   *
   * @param authorization - Contexto que dejó `PermissionsGuard` (`BILLING.READ` ya concedido).
   * @returns Los datos fiscales del perfil de la cuenta activa.
   *
   * @throws {BillingTaxDetailsNotFoundException} (404) Si la cuenta no tiene perfil de
   *   facturación o el perfil no tiene datos fiscales.
   *
   * @example
   * ```ts
   * const taxDetails = await useCase.execute(authorization);
   * taxDetails.taxId; // 'ACM800101AB1'
   * ```
   */
  async execute(
    authorization: AuthorizationContext,
  ): Promise<BillingTaxDetailsEntity> {
    const profile = await this.billingOwner.findProfileByOwner(
      toBillingOwnerFromAuthorization(authorization),
    );
    if (!profile) {
      throw new BillingTaxDetailsNotFoundException(null);
    }

    const taxDetails = await this.taxDetailsRepository.findOne({
      where: { billingProfileId: profile.id },
    });
    if (!taxDetails) {
      throw new BillingTaxDetailsNotFoundException(profile.id);
    }

    return taxDetails;
  }
}
