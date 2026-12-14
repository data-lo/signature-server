import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { AuthorizationContext } from 'src/authorization/interfaces/authorization-context.interface';
import { BillingTaxDetailsNotFoundException } from '../exceptions/billing.exceptions';
import { BillingOwnerService } from '../profiles/billing-owner.service';
import { toBillingOwnerFromAuthorization } from '../profiles/billing-owner.util';
import { BillingTaxDetailsEntity } from './billing-tax-details.entity';
import {
  assertValidBillingTaxDetails,
  pickBillingTaxDetails,
  type BillingTaxDetailsInput,
} from './billing-tax-details.validation';

/**
 * Reemplaza los datos fiscales existentes del perfil de facturación de la cuenta activa
 * autorizada.
 *
 * Sólo reemplaza: si el perfil no tiene registro responde 404, y crearlo es trabajo de
 * `CreateBillingTaxDetailsUseCase`.
 */
@Injectable()
export class ReplaceBillingTaxDetailsUseCase {
  private readonly logger = new Logger(ReplaceBillingTaxDetailsUseCase.name);

  constructor(
    private readonly billingOwner: BillingOwnerService,
    @InjectRepository(BillingTaxDetailsEntity)
    private readonly taxDetailsRepository: Repository<BillingTaxDetailsEntity>,
  ) {}

  /**
   * Valida los datos y escribe los seis campos sobre el registro del perfil de la cuenta activa.
   *
   * **`updated_at` se renueva siempre**, aunque los valores sean idénticos a los guardados: el
   * `UPDATE` lo fija explícitamente en vez de dejarlo a `@UpdateDateColumn`, que con `save()` no
   * emite nada si ningún campo cambió. Así la fecha dice cuándo el cliente confirmó sus datos por
   * última vez.
   *
   * @param authorization - Contexto que dejó `PermissionsGuard` (`BILLING.MANAGE` ya concedido).
   * @param details - Los seis datos fiscales, normalizados por el DTO.
   * @returns El registro tal como quedó en la base.
   *
   * @throws {InvalidBillingTaxDetailsException} (400) Si los datos no pasan la validación fiscal.
   * @throws {BillingTaxDetailsNotFoundException} (404) Si la cuenta no tiene perfil o el perfil
   *   no tiene datos fiscales que reemplazar.
   * @throws {QueryFailedError} Si la base rechaza la escritura.
   *
   * @example
   * ```ts
   * const taxDetails = await useCase.execute(authorization, { ...details, taxRegimeCode: '626' });
   * ```
   */
  async execute(
    authorization: AuthorizationContext,
    details: BillingTaxDetailsInput,
  ): Promise<BillingTaxDetailsEntity> {
    const fields = pickBillingTaxDetails(details);
    assertValidBillingTaxDetails(fields);

    const profile = await this.billingOwner.findProfileByOwner(
      toBillingOwnerFromAuthorization(authorization),
    );
    if (!profile) {
      throw new BillingTaxDetailsNotFoundException(null);
    }

    const existing = await this.taxDetailsRepository.findOne({
      where: { billingProfileId: profile.id },
    });
    if (!existing) {
      throw new BillingTaxDetailsNotFoundException(profile.id);
    }

    await this.taxDetailsRepository.update(
      { id: existing.id },
      { ...fields, updatedAt: () => 'CURRENT_TIMESTAMP' },
    );
    const saved = await this.taxDetailsRepository.findOne({
      where: { id: existing.id },
    });
    if (!saved) {
      // Sólo si otro proceso borró el perfil (y su registro, en cascada) entre las dos consultas.
      throw new BillingTaxDetailsNotFoundException(profile.id);
    }

    this.logger.log(
      `Datos fiscales ${saved.id} actualizados para el perfil ${profile.id}.`,
    );
    return saved;
  }
}
