import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import type { AuthorizationContext } from 'src/authorization/interfaces/authorization-context.interface';
import { BillingTaxDetailsAlreadyExistsException } from '../exceptions/billing.exceptions';
import { BillingOwnerService } from '../profiles/billing-owner.service';
import { toBillingOwnerFromAuthorization } from '../profiles/billing-owner.util';
import { BillingTaxDetailsEntity } from './billing-tax-details.entity';
import {
  assertValidBillingTaxDetails,
  pickBillingTaxDetails,
  type BillingTaxDetailsInput,
} from './billing-tax-details.validation';

/** Código de Postgres para la violación de una restricción `UNIQUE`. */
const UNIQUE_VIOLATION = '23505';

/**
 * Crea los datos fiscales del perfil de facturación de la cuenta activa autorizada.
 *
 * Sólo crea: si el perfil ya tiene un registro responde 409, y reemplazarlo es trabajo de
 * `ReplaceBillingTaxDetailsUseCase`.
 */
@Injectable()
export class CreateBillingTaxDetailsUseCase {
  private readonly logger = new Logger(CreateBillingTaxDetailsUseCase.name);

  constructor(
    private readonly billingOwner: BillingOwnerService,
    @InjectRepository(BillingTaxDetailsEntity)
    private readonly taxDetailsRepository: Repository<BillingTaxDetailsEntity>,
  ) {}

  /**
   * Valida los datos y los inserta en el perfil de la cuenta activa.
   *
   * Valida ANTES de resolver el perfil, para no crearle uno a la cuenta con datos que se van a
   * rechazar. Si la cuenta todavía no tiene perfil se crea (`getOrCreateProfile`), igual que al
   * abrir un checkout. Dos `POST` simultáneos del mismo perfil pasan los dos por la búsqueda; el
   * segundo choca con `UQ_billing_tax_details_billing_profile_id` y también responde 409.
   *
   * @param authorization - Contexto que dejó `PermissionsGuard` (`BILLING.MANAGE` ya concedido).
   * @param details - Los seis datos fiscales, normalizados por el DTO.
   * @returns El registro creado.
   *
   * @throws {InvalidBillingTaxDetailsException} (400) Si los datos no pasan la validación fiscal.
   * @throws {BillingTaxDetailsAlreadyExistsException} (409) Si el perfil ya tiene datos fiscales.
   * @throws {QueryFailedError} Si la base rechaza la escritura por otro motivo.
   *
   * @example
   * ```ts
   * const taxDetails = await useCase.execute(authorization, {
   *   legalName: 'ACME SA DE CV',
   *   taxId: 'ACM800101AB1',
   *   personType: TAX_PERSON_TYPE_ENUM.LEGAL_PERSON,
   *   invoiceUsageCode: 'G03',
   *   taxRegimeCode: '601',
   *   taxPostalCode: '06600',
   * });
   * ```
   */
  async execute(
    authorization: AuthorizationContext,
    details: BillingTaxDetailsInput,
  ): Promise<BillingTaxDetailsEntity> {
    const fields = pickBillingTaxDetails(details);
    assertValidBillingTaxDetails(fields);

    const profile = await this.billingOwner.getOrCreateProfile(
      toBillingOwnerFromAuthorization(authorization),
    );

    const existing = await this.taxDetailsRepository.findOne({
      where: { billingProfileId: profile.id },
    });
    if (existing) {
      throw new BillingTaxDetailsAlreadyExistsException(profile.id);
    }

    try {
      const taxDetails = await this.taxDetailsRepository.save(
        this.taxDetailsRepository.create({
          billingProfileId: profile.id,
          ...fields,
        }),
      );
      this.logger.log(
        `Datos fiscales ${taxDetails.id} capturados para el perfil ${profile.id}.`,
      );
      return taxDetails;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new BillingTaxDetailsAlreadyExistsException(profile.id);
      }
      throw error;
    }
  }
}

/**
 * Indica si el error es la violación de una restricción `UNIQUE` de Postgres.
 *
 * @param error - Lo que lanzó el repositorio.
 * @returns `true` si es un `QueryFailedError` con código `23505`.
 * @throws Nunca lanza.
 *
 * @example
 * ```ts
 * isUniqueViolation(error); // true si chocó con UQ_billing_tax_details_billing_profile_id
 * ```
 */
function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof QueryFailedError &&
    (error.driverError as { code?: string } | undefined)?.code ===
      UNIQUE_VIOLATION
  );
}
