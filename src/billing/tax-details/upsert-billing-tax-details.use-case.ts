import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { BillingOwnerService } from '../profiles/billing-owner.service';
import { BillingTaxDetailsEntity } from './billing-tax-details.entity';
import {
  assertValidBillingTaxDetails,
  type BillingTaxDetailsInput,
} from './billing-tax-details.validation';

/** Lo que recibe el caso de uso: quién pide, desde qué cuenta y los datos completos. */
export interface UpsertBillingTaxDetailsCommand {
  userId: string;
  accountId: string;
  details: BillingTaxDetailsInput;
}

/** El registro guardado y si se creó en esta llamada (`false` = se actualizó el existente). */
export interface UpsertBillingTaxDetailsResult {
  taxDetails: BillingTaxDetailsEntity;
  created: boolean;
}

/** Código de Postgres para la violación de una restricción `UNIQUE`. */
const UNIQUE_VIOLATION = '23505';

/**
 * Crea o reemplaza los datos fiscales del perfil de facturación de la cuenta activa.
 *
 * El perfil se resuelve igual que en el resto de facturación (`BillingOwnerService`): en una
 * cuenta personal es el de esa cuenta, en una organización el compartido por todos sus miembros.
 * Por eso dos miembros de la misma organización editan el mismo registro.
 */
@Injectable()
export class UpsertBillingTaxDetailsUseCase {
  private readonly logger = new Logger(UpsertBillingTaxDetailsUseCase.name);

  constructor(
    private readonly billingOwner: BillingOwnerService,
    @InjectRepository(BillingTaxDetailsEntity)
    private readonly taxDetailsRepository: Repository<BillingTaxDetailsEntity>,
  ) {}

  /**
   * Valida los datos y los guarda en el perfil de la cuenta activa: inserta la primera vez y
   * reemplaza todos los campos después.
   *
   * Valida ANTES de resolver el perfil, para no crearle uno a la cuenta con datos que se van a
   * rechazar. Si el perfil no existe todavía se crea (`getOrCreateProfile`), igual que al abrir un
   * checkout. Al actualizar, `updated_at` lo renueva TypeORM sólo si algún campo cambió.
   *
   * Dos guardados simultáneos del mismo perfil pueden pasar los dos por la búsqueda antes de que
   * ninguno inserte; el segundo choca con `UQ_billing_tax_details_billing_profile_id` y se
   * convierte en una actualización del registro que acaba de crear el primero.
   *
   * @param command - Usuario, cuenta activa (`X-Account-Id`) y datos fiscales normalizados.
   * @returns El registro guardado y si se creó en esta llamada.
   *
   * @throws {InvalidBillingTaxDetailsException} (400) Si los datos no pasan la validación fiscal.
   * @throws {MissingActiveAccountException} (400) Si falta la cuenta activa.
   * @throws {ForbiddenException} (403) Si el usuario no es miembro activo de esa cuenta.
   * @throws {QueryFailedError} Si la base rechaza la escritura por otro motivo.
   *
   * @example
   * ```ts
   * const { taxDetails, created } = await useCase.execute({
   *   userId: 'usr-1',
   *   accountId: 'acc-1',
   *   details: {
   *     legalName: 'ACME SA DE CV',
   *     taxId: 'ACM800101AB1',
   *     personType: TAX_PERSON_TYPE_ENUM.LEGAL_PERSON,
   *     invoicePurpose: 'G03',
   *     taxRegimeCode: '601',
   *     taxPostalCode: '06600',
   *   },
   * });
   * ```
   */
  async execute(
    command: UpsertBillingTaxDetailsCommand,
  ): Promise<UpsertBillingTaxDetailsResult> {
    const details = pickTaxDetails(command.details);
    assertValidBillingTaxDetails(details);

    const profile = await this.billingOwner.resolveProfile(
      command.userId,
      command.accountId,
    );

    const existing = await this.taxDetailsRepository.findOne({
      where: { billingProfileId: profile.id },
    });
    if (existing) {
      return {
        taxDetails: await this.replace(existing, details),
        created: false,
      };
    }

    try {
      const taxDetails = await this.taxDetailsRepository.save(
        this.taxDetailsRepository.create({
          billingProfileId: profile.id,
          ...details,
        }),
      );
      this.logger.log(
        `Datos fiscales ${taxDetails.id} capturados para el perfil ${profile.id}.`,
      );
      return { taxDetails, created: true };
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }
      const raced = await this.taxDetailsRepository.findOne({
        where: { billingProfileId: profile.id },
      });
      if (!raced) {
        throw error;
      }
      return { taxDetails: await this.replace(raced, details), created: false };
    }
  }

  /**
   * Reemplaza los campos fiscales de un registro existente y lo guarda.
   *
   * @param existing - Registro actual del perfil.
   * @param details - Datos nuevos, ya validados.
   * @returns El registro guardado, con `updated_at` renovado si algo cambió.
   * @throws {QueryFailedError} Si la base rechaza la escritura.
   *
   * @example
   * ```ts
   * await this.replace(existing, details);
   * ```
   */
  private async replace(
    existing: BillingTaxDetailsEntity,
    details: BillingTaxDetailsInput,
  ): Promise<BillingTaxDetailsEntity> {
    const saved = await this.taxDetailsRepository.save(
      this.taxDetailsRepository.merge(existing, details),
    );
    this.logger.log(
      `Datos fiscales ${saved.id} actualizados para el perfil ${saved.billingProfileId}.`,
    );
    return saved;
  }
}

/**
 * Copia sólo los seis campos fiscales, para que nada más del objeto recibido (un `id`, un
 * `billingProfileId`) llegue a la fila.
 *
 * @param details - Datos recibidos.
 * @returns Los campos fiscales y nada más.
 * @throws Nunca lanza.
 *
 * @example
 * ```ts
 * pickTaxDetails({ ...dto, id: 'otro' }); // sin `id`
 * ```
 */
function pickTaxDetails(
  details: BillingTaxDetailsInput,
): BillingTaxDetailsInput {
  return {
    legalName: details.legalName,
    taxId: details.taxId,
    personType: details.personType,
    invoicePurpose: details.invoicePurpose,
    taxRegimeCode: details.taxRegimeCode,
    taxPostalCode: details.taxPostalCode,
  };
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
