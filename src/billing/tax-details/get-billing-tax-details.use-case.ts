import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BillingOwnerService } from '../profiles/billing-owner.service';
import { BillingTaxDetailsEntity } from './billing-tax-details.entity';

/** Quién pregunta y desde qué cuenta activa. */
export interface GetBillingTaxDetailsQuery {
  userId: string;
  accountId: string;
}

/**
 * Lee los datos fiscales del perfil de facturación de la cuenta activa.
 *
 * No crea nada: si la cuenta no tiene perfil, o el perfil no tiene datos fiscales, responde
 * `null`, que para el formulario es "todavía no capturados".
 */
@Injectable()
export class GetBillingTaxDetailsUseCase {
  constructor(
    private readonly billingOwner: BillingOwnerService,
    @InjectRepository(BillingTaxDetailsEntity)
    private readonly taxDetailsRepository: Repository<BillingTaxDetailsEntity>,
  ) {}

  /**
   * Comprueba la membresía, resuelve el perfil de la cuenta activa y devuelve sus datos fiscales.
   *
   * @param query - Usuario y cuenta activa (`X-Account-Id`).
   * @returns Los datos fiscales, o `null` si no hay perfil o no se han capturado.
   *
   * @throws {MissingActiveAccountException} (400) Si falta la cuenta activa.
   * @throws {ForbiddenException} (403) Si el usuario no es miembro activo de esa cuenta.
   *
   * @example
   * ```ts
   * const taxDetails = await useCase.execute({ userId: 'usr-1', accountId: 'acc-1' });
   * taxDetails?.taxId; // 'ACM800101AB1'
   * ```
   */
  async execute(
    query: GetBillingTaxDetailsQuery,
  ): Promise<BillingTaxDetailsEntity | null> {
    const owner = await this.billingOwner.resolveOwner(
      query.userId,
      query.accountId,
    );
    const profile = await this.billingOwner.findProfileByOwner(owner);
    if (!profile) {
      return null;
    }

    return this.taxDetailsRepository.findOne({
      where: { billingProfileId: profile.id },
    });
  }
}
