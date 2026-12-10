import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, MoreThan, Not, Repository } from 'typeorm';
import Stripe = require('stripe');
import { BILLING_INTERVAL_ENUM } from '../enums/billing-interval.enum';
import { CATALOG_ITEM_TYPE_ENUM } from '../enums/catalog-item-type.enum';
import { CATALOG_PRICE_BILLING_MODE_ENUM } from '../enums/catalog-price-billing-mode.enum';
import { CATALOG_SOURCE_ENUM } from '../enums/catalog-source.enum';
import { CATALOG_TYPE_ENUM } from '../enums/catalog-type.enum';
import { PLAN_CREATION_SOURCE_ENUM } from '../enums/plan-creation-source.enum';
import {
  ConflictingCreditOfferException,
  MissingDocumentPackMetadataException,
  MissingPlanTypeMetadataException,
  UnknownEligiblePlanMetadataException,
} from './exceptions/catalog-sync.exceptions';
import { CatalogItemEntity } from './catalog-item.entity';
import { CatalogPriceEntity } from './catalog-price.entity';
import { CreditPackEntity } from './credit-pack.entity';
import { CREDIT_TYPE_ENUM, parseCreditType } from '../enums/credit-type.enum';
import { PlanEntity } from './plan.entity';
import { catalogScopesOverlap } from './catalog-scope.util';

const DEFAULT_NEW_PLAN_MONTHLY_DOCUMENT_LIMIT = 1;

const SUPPORTED_INTERVALS: Record<string, BILLING_INTERVAL_ENUM> = {
  month: BILLING_INTERVAL_ENUM.MONTH,
  year: BILLING_INTERVAL_ENUM.YEAR,
};

/**
 * Mantiene el catálogo local a partir de los eventos de Stripe. El producto crea el ítem de
 * catálogo y su detalle (plan o paquete); el precio crea/versiona la oferta cobrable. Así el
 * modelo local también admite ítems MANUAL sin ids de Stripe.
 */
@Injectable()
export class CatalogSyncService {
  private readonly logger = new Logger(CatalogSyncService.name);

  constructor(
    @InjectRepository(CatalogItemEntity)
    private readonly catalogItemRepository: Repository<CatalogItemEntity>,
    @InjectRepository(CatalogPriceEntity)
    private readonly catalogPriceRepository: Repository<CatalogPriceEntity>,
    @InjectRepository(PlanEntity)
    private readonly planRepository: Repository<PlanEntity>,
    @InjectRepository(CreditPackEntity)
    private readonly creditPackRepository: Repository<CreditPackEntity>,
  ) {}

  /** `product.created` / `product.updated`: materializa el ítem y su detalle sin inventar dinero. */
  async syncProductUpserted(product: Stripe.Product): Promise<void> {
    switch (this.resolveCatalogType(product)) {
      case CATALOG_TYPE_ENUM.PLAN:
        await this.upsertPlan(product);
        return;
      case CATALOG_TYPE_ENUM.DOCUMENT_PACK: {
        const item = await this.upsertCatalogItem(
          product,
          CATALOG_ITEM_TYPE_ENUM.DOCUMENT_CREDIT,
        );
        // Si documentsGranted sólo vive en Price, este detalle se terminará de crear en
        // price.created. El ítem sí queda registrado desde product.created.
        await this.upsertCreditPack(item, product, null);
        return;
      }
      default:
        return;
    }
  }

  async syncProductDeleted(product: Stripe.Product): Promise<void> {
    const itemType = this.toItemType(this.resolveCatalogType(product));
    if (!itemType) {
      return;
    }

    const item = await this.catalogItemRepository.findOne({
      where: { stripeProductId: product.id, itemType },
    });
    if (!item) {
      this.logger.warn(
        `product.deleted para ${product.id} sin un catalog_item local vinculado.`,
      );
      return;
    }

    if (item.source === CATALOG_SOURCE_ENUM.MANUAL) {
      this.logger.warn(
        `product.deleted para ${product.id} no desactiva el catalog_item MANUAL ${item.id}.`,
      );
      return;
    }

    item.isActive = false;
    await this.catalogItemRepository.save(item);
  }

  /** `price.created` / `price.updated`: asegura primero ítem + detalle y luego la oferta. */
  async syncPriceUpserted(
    price: Stripe.Price,
    product: Stripe.Product,
  ): Promise<void> {
    switch (this.resolveCatalogType(product)) {
      case CATALOG_TYPE_ENUM.PLAN: {
        const plan = await this.upsertPlan(product);
        if (!plan.catalogItemId) {
          throw new Error(
            `El plan ${plan.planType} no quedó vinculado a un catalog_item.`,
          );
        }
        await this.upsertPlanPrice(price, plan);
        return;
      }
      case CATALOG_TYPE_ENUM.DOCUMENT_PACK: {
        const item = await this.upsertCatalogItem(
          product,
          CATALOG_ITEM_TYPE_ENUM.DOCUMENT_CREDIT,
        );
        await this.upsertDocumentPackPrice(price, product, item);
        return;
      }
      default:
        return;
    }
  }

  private resolveCatalogType(
    product: Stripe.Product,
  ): CATALOG_TYPE_ENUM | null {
    const raw = product.metadata?.catalogType?.trim().toLowerCase();
    if (!raw) {
      return null;
    }

    const type = Object.values(CATALOG_TYPE_ENUM).find(
      (value) => value === raw,
    );
    if (!type) {
      this.logger.warn(
        `Producto de Stripe ${product.id} con metadata.catalogType='${raw}' no reconocida; se ignora.`,
      );
      return null;
    }
    return type;
  }

  private toItemType(
    catalogType: CATALOG_TYPE_ENUM | null,
  ): CATALOG_ITEM_TYPE_ENUM | null {
    if (catalogType === CATALOG_TYPE_ENUM.PLAN) {
      return CATALOG_ITEM_TYPE_ENUM.PLAN;
    }
    if (catalogType === CATALOG_TYPE_ENUM.DOCUMENT_PACK) {
      return CATALOG_ITEM_TYPE_ENUM.DOCUMENT_CREDIT;
    }
    return null;
  }

  private async upsertCatalogItem(
    product: Stripe.Product,
    itemType: CATALOG_ITEM_TYPE_ENUM,
  ): Promise<CatalogItemEntity> {
    const existing = await this.catalogItemRepository.findOne({
      where: { stripeProductId: product.id, itemType },
    });

    if (existing) {
      if (existing.source === CATALOG_SOURCE_ENUM.MANUAL) {
        this.logger.warn(
          `El catalog_item ${existing.id} está marcado MANUAL; el webhook no sobrescribe sus datos.`,
        );
        return existing;
      }
      existing.name = product.name;
      existing.isActive = product.active;
      return this.catalogItemRepository.save(existing);
    }

    const item = this.catalogItemRepository.create({
      itemType,
      source: CATALOG_SOURCE_ENUM.STRIPE,
      name: product.name,
      isActive: product.active,
      stripeProductId: product.id,
    });
    const created = await this.catalogItemRepository.save(item);
    this.logger.log(
      `catalog_item ${created.id} creado desde el producto de Stripe ${product.id}.`,
    );
    return created;
  }

  private resolvePlanType(product: Stripe.Product): string | null {
    return (
      product.metadata?.planType?.trim() ||
      product.metadata?.planCode?.trim() ||
      null
    );
  }

  private resolveDocumentsIncluded(product: Stripe.Product): number | null {
    return this.parsePositiveInteger(product.metadata?.documentsIncluded);
  }

  private async upsertPlan(product: Stripe.Product): Promise<PlanEntity> {
    const planType = this.resolvePlanType(product);
    if (!planType) {
      throw new MissingPlanTypeMetadataException(product.id);
    }

    let plan = await this.planRepository.findOne({
      where: { stripeProductId: product.id },
    });
    if (!plan) {
      plan = await this.planRepository.findOne({
        where: { planType },
      });
    }

    if (plan?.stripeProductId && plan.stripeProductId !== product.id) {
      throw new Error(
        `El plan ${plan.planType} ya está vinculado al producto ${plan.stripeProductId}; no puede reutilizarse para ${product.id}.`,
      );
    }

    const item = await this.resolvePlanCatalogItem(product, plan);
    const documentsIncluded = this.resolveDocumentsIncluded(product);
    if (plan) {
      // Un plan manual puede vincularse a Stripe para ser cobrado, pero sus beneficios no se
      // reescriben desde metadata. El ítem/price de Stripe siguen disponibles para checkout.
      plan.catalogItemId = item.id;
      plan.stripeProductId = product.id;
      if (plan.creationSource === PLAN_CREATION_SOURCE_ENUM.STRIPE) {
        plan.name = product.name;
        plan.isActive = product.active;
        if (documentsIncluded !== null) {
          plan.documentsIncluded = documentsIncluded;
        }
      }
      return this.planRepository.save(plan);
    }

    const created = this.planRepository.create({
      planType,
      catalogItemId: item.id,
      name: product.name,
      isActive: product.active,
      creationSource: PLAN_CREATION_SOURCE_ENUM.STRIPE,
      stripeProductId: product.id,
      documentsIncluded:
        documentsIncluded ?? DEFAULT_NEW_PLAN_MONTHLY_DOCUMENT_LIMIT,
    });
    const saved = await this.planRepository.save(created);
    this.logger.warn(
      `Plan ${saved.planType} creado desde Stripe con ${saved.documentsIncluded} documentos incluidos.`,
    );
    return saved;
  }

  /**
   * Un plan creado manualmente ya tiene su propio catalog_item. Cuando se le publica un producto
   * de Stripe, se vincula ESE ítem en vez de crear otro y dejar el manual huérfano.
   */
  private async resolvePlanCatalogItem(
    product: Stripe.Product,
    plan: PlanEntity | null,
  ): Promise<CatalogItemEntity> {
    if (plan?.catalogItemId) {
      const existingItem = await this.catalogItemRepository.findOne({
        where: {
          id: plan.catalogItemId,
          itemType: CATALOG_ITEM_TYPE_ENUM.PLAN,
        },
      });

      if (existingItem) {
        if (
          existingItem.stripeProductId &&
          existingItem.stripeProductId !== product.id
        ) {
          throw new Error(
            `El catalog_item ${existingItem.id} ya está vinculado al producto ${existingItem.stripeProductId}.`,
          );
        }

        existingItem.stripeProductId = product.id;
        if (existingItem.source === CATALOG_SOURCE_ENUM.STRIPE) {
          existingItem.name = product.name;
          existingItem.isActive = product.active;
        }
        return this.catalogItemRepository.save(existingItem);
      }
    }

    return this.upsertCatalogItem(product, CATALOG_ITEM_TYPE_ENUM.PLAN);
  }

  private async upsertPlanPrice(
    price: Stripe.Price,
    plan: PlanEntity,
  ): Promise<void> {
    const interval = this.resolveRecurringInterval(price, 'plan');
    if (!interval || price.unit_amount == null || !plan.catalogItemId) {
      return;
    }

    await this.upsertCatalogPrice({
      price,
      catalogItemId: plan.catalogItemId,
      eligiblePlanType: null,
      billingMode: CATALOG_PRICE_BILLING_MODE_ENUM.RECURRING,
      interval,
      versionPreviousPrice: true,
    });
  }

  private async upsertDocumentPackPrice(
    price: Stripe.Price,
    product: Stripe.Product,
    item: CatalogItemEntity,
  ): Promise<void> {
    if (price.unit_amount == null) {
      this.logger.warn(
        `El precio ${price.id} del paquete ${product.id} no tiene unit_amount; no se sincroniza.`,
      );
      return;
    }
    if (price.recurring) {
      this.logger.warn(
        `El precio ${price.id} del paquete ${product.id} es recurrente; los créditos sólo admiten pago único.`,
      );
      return;
    }

    const pack = await this.upsertCreditPack(item, product, price);
    if (!pack) {
      throw new MissingDocumentPackMetadataException(
        price.id,
        'documentsGranted',
      );
    }
    const eligiblePlanType = await this.resolveEligiblePlanType(price, product);
    if (price.active && eligiblePlanType) {
      await this.assertNoConflictingCreditOffer(
        price,
        item,
        pack,
        eligiblePlanType,
      );
    }
    await this.upsertCatalogPrice({
      price,
      catalogItemId: item.id,
      eligiblePlanType,
      billingMode: CATALOG_PRICE_BILLING_MODE_ENUM.ONE_TIME,
      interval: null,
      // Cada precio de créditos se versiona por su propio stripe_price_id; la regla de una oferta
      // por tipo la aplica `assertNoConflictingCreditOffer` antes de llegar aquí.
      versionPreviousPrice: false,
    });
  }

  /**
   * Impide que un precio de paquete se convierta en una segunda oferta del mismo tipo de crédito
   * para alguna cuenta del plan.
   *
   * Hay conflicto con otro `catalog_price` si es de pago único, está activo y sigue vigente
   * (`effective_to` nulo o futuro), pertenece a un ítem `DOCUMENT_CREDIT` activo con paquete del
   * mismo `credit_type`, tiene el mismo `eligible_plan_type`, es de otro `stripe_price_id` (el
   * mismo precio se versiona, no compite consigo mismo) y los alcances de los dos ítems se cruzan
   * (`catalogScopesOverlap`). La moneda no separa ofertas: la cuenta vería las dos.
   *
   * No hay restricción de base de datos equivalente: plan, tipo, alcance y vigencia viven en
   * tablas distintas. Lo que se cuele por otro camino lo detiene `findAvailableCreditOffers`.
   *
   * @param price - Precio de Stripe activo que se está sincronizando.
   * @param item - Ítem de catálogo del paquete.
   * @param pack - Paquete del ítem, con su tipo de crédito.
   * @param eligiblePlanType - Plan al que se restringe el precio.
   * @returns Nada si no hay conflicto.
   *
   * @throws {ConflictingCreditOfferException} Si el precio chocaría con otra oferta vigente.
   *
   * @example
   * ```ts
   * await this.assertNoConflictingCreditOffer(price, item, pack, 'premium');
   * ```
   */
  private async assertNoConflictingCreditOffer(
    price: Stripe.Price,
    item: CatalogItemEntity,
    pack: CreditPackEntity,
    eligiblePlanType: string,
  ): Promise<void> {
    const now = new Date();
    const vigente = {
      isActive: true,
      billingMode: CATALOG_PRICE_BILLING_MODE_ENUM.ONE_TIME,
      eligiblePlanType,
      stripePriceId: Not(price.id),
      catalogItem: {
        isActive: true,
        itemType: CATALOG_ITEM_TYPE_ENUM.DOCUMENT_CREDIT,
        creditPack: { creditType: pack.creditType },
      },
    };
    const candidates = await this.catalogPriceRepository.find({
      // El arreglo es un OR: `NULL > now` es nulo, no falso, y dejaría fuera los que no caducan.
      where: [
        { ...vigente, effectiveTo: IsNull() },
        { ...vigente, effectiveTo: MoreThan(now) },
      ],
      relations: { catalogItem: { scopes: true } },
    });
    if (!candidates.length) {
      return;
    }

    const itemScopes = (
      await this.catalogItemRepository.findOne({
        where: { id: item.id },
        relations: { scopes: true },
      })
    )?.scopes;
    const conflicting = candidates.filter((candidate) =>
      catalogScopesOverlap(itemScopes, candidate.catalogItem.scopes),
    );
    if (conflicting.length) {
      throw new ConflictingCreditOfferException(
        price.id,
        pack.creditType,
        eligiblePlanType,
        conflicting.map((candidate) => candidate.id),
      );
    }
  }

  /**
   * Crea o actualiza la fila de `credit_packs` de un ítem de catálogo con la metadata de Stripe.
   *
   * Sólo los ítems de origen Stripe se actualizan; los administrados en nuestra base se respetan.
   *
   * @param item - Ítem de catálogo del paquete.
   * @param product - Product de Stripe.
   * @param price - Price recibido, o `null` cuando el evento es del Product.
   * @returns El paquete guardado, o el existente (posiblemente `null`) si aún no hay cantidad.
   *
   * @throws {MissingDocumentPackMetadataException} Si la cantidad o el tipo de crédito traen un
   *   valor inválido.
   *
   * @example
   * ```ts
   * const pack = await this.upsertCreditPack(item, product, price); // pack.quantity === 50
   * ```
   */
  private async upsertCreditPack(
    item: CatalogItemEntity,
    product: Stripe.Product,
    price: Stripe.Price | null,
  ): Promise<CreditPackEntity | null> {
    const quantity = this.resolvePackQuantity(price, product);
    const creditType = this.resolveCreditType(price, product);
    const existing = await this.creditPackRepository.findOne({
      where: { catalogItemId: item.id },
    });

    if (quantity === null) {
      if (!existing) {
        this.logger.warn(
          `catalog_item ${item.id} creado sin credit_pack: falta metadata.documentsGranted; se completará al recibir price.created.`,
        );
      }
      return existing;
    }

    if (existing) {
      if (item.source === CATALOG_SOURCE_ENUM.STRIPE) {
        existing.quantity = quantity;
        existing.creditType = creditType;
        return this.creditPackRepository.save(existing);
      }
      return existing;
    }

    const pack = this.creditPackRepository.create({
      catalogItemId: item.id,
      quantity,
      creditType,
    });
    const created = await this.creditPackRepository.save(pack);
    this.logger.log(
      `credit_pack ${created.id} creado para catalog_item ${item.id}.`,
    );
    return created;
  }

  /**
   * Créditos que concede una unidad del paquete, de `metadata.documentsGranted` del Price o del
   * Product. La clave de Stripe conserva su nombre histórico para no obligar a reconfigurar los
   * productos; en nuestra base se guarda como `credit_packs.quantity`.
   *
   * @param price - Price recibido, si lo hay.
   * @param product - Product del paquete.
   * @returns La cantidad, o `null` si la metadata no la trae.
   *
   * @throws {MissingDocumentPackMetadataException} Si el valor no es un entero positivo.
   *
   * @example
   * ```ts
   * this.resolvePackQuantity(price, product); // 50
   * ```
   */
  private resolvePackQuantity(
    price: Stripe.Price | null,
    product: Stripe.Product,
  ): number | null {
    const raw =
      price?.metadata?.documentsGranted ?? product.metadata?.documentsGranted;
    if (raw == null || !raw.trim()) {
      return null;
    }
    const value = this.parsePositiveInteger(raw);
    if (value === null) {
      throw new MissingDocumentPackMetadataException(
        price?.id ?? product.id,
        'documentsGranted',
      );
    }
    return value;
  }

  /**
   * Tipo de crédito que acredita el paquete, de `metadata.creditType` del Price o del Product.
   *
   * Sin la clave, el paquete es documental: es lo que eran todos los paquetes antes de los
   * créditos biométricos, así que los productos existentes no necesitan tocarse en Stripe.
   *
   * @param price - Price recibido, si lo hay.
   * @param product - Product del paquete.
   * Acepta también los nombres anteriores a la migración 109 (`DOCUMENT_SIGNATURE`,
   * `BIOMETRIC_SIGNATURE`): los productos ya dados de alta en Stripe con ellos siguen
   * sincronizándose sin tocarlos en el panel.
   *
   * @returns `DOCUMENT` o `BIOMETRIC`.
   *
   * @throws {MissingDocumentPackMetadataException} Si `creditType` trae un valor desconocido:
   *   acreditar el tipo equivocado regalaría o escatimaría un producto distinto del que se pagó.
   *
   * @example
   * ```ts
   * this.resolveCreditType(price, product); // CREDIT_TYPE_ENUM.BIOMETRIC
   * ```
   */
  private resolveCreditType(
    price: Stripe.Price | null,
    product: Stripe.Product,
  ): CREDIT_TYPE_ENUM {
    const raw = (
      price?.metadata?.creditType ?? product.metadata?.creditType
    )?.trim();
    if (!raw) {
      return CREDIT_TYPE_ENUM.DOCUMENT;
    }

    const value = parseCreditType(raw);
    if (!value) {
      throw new MissingDocumentPackMetadataException(
        price?.id ?? product.id,
        'creditType',
      );
    }
    return value;
  }

  private async resolveEligiblePlanType(
    price: Stripe.Price,
    product: Stripe.Product,
  ): Promise<string | null> {
    const planType =
      price.metadata?.eligiblePlanType?.trim() ||
      product.metadata?.eligiblePlanType?.trim();
    if (!planType) {
      return null;
    }
    const plan = await this.planRepository.findOne({ where: { planType } });
    if (!plan) {
      throw new UnknownEligiblePlanMetadataException(price.id, planType);
    }
    return plan.planType;
  }

  private async upsertCatalogPrice(input: {
    price: Stripe.Price;
    catalogItemId: string;
    eligiblePlanType: string | null;
    billingMode: CATALOG_PRICE_BILLING_MODE_ENUM;
    interval: BILLING_INTERVAL_ENUM | null;
    versionPreviousPrice: boolean;
  }): Promise<void> {
    const {
      price,
      catalogItemId,
      eligiblePlanType,
      billingMode,
      interval,
      versionPreviousPrice,
    } = input;
    const intervalCount = interval
      ? (price.recurring?.interval_count ?? 1)
      : null;
    const activeVersion = await this.catalogPriceRepository.findOne({
      where: { stripePriceId: price.id, isActive: true },
      order: { effectiveFrom: 'DESC' },
    });

    if (!price.active) {
      if (activeVersion) {
        activeVersion.isActive = false;
        activeVersion.effectiveTo = activeVersion.effectiveTo ?? new Date();
        await this.catalogPriceRepository.save(activeVersion);
      }
      return;
    }

    if (
      activeVersion &&
      this.hasSamePrice(
        activeVersion,
        catalogItemId,
        eligiblePlanType,
        price,
        billingMode,
        interval,
        intervalCount,
      )
    ) {
      return;
    }

    const now = new Date();
    if (activeVersion) {
      activeVersion.isActive = false;
      activeVersion.effectiveTo = activeVersion.effectiveTo ?? now;
      await this.catalogPriceRepository.save(activeVersion);
    }

    if (versionPreviousPrice) {
      await this.catalogPriceRepository.update(
        {
          catalogItemId,
          currency: price.currency,
          billingMode,
          interval,
          intervalCount,
          isActive: true,
        },
        { isActive: false, effectiveTo: now },
      );
    }

    const created = this.catalogPriceRepository.create({
      catalogItemId,
      eligiblePlanType,
      source: CATALOG_SOURCE_ENUM.STRIPE,
      stripePriceId: price.id,
      amount: price.unit_amount as number,
      currency: price.currency,
      billingMode,
      interval,
      intervalCount,
      isActive: true,
      effectiveFrom: now,
      effectiveTo: null,
    });
    await this.catalogPriceRepository.save(created);
    this.logger.log(
      `catalog_price creado para Stripe ${price.id} e item ${catalogItemId}.`,
    );
  }

  private hasSamePrice(
    version: CatalogPriceEntity,
    catalogItemId: string,
    eligiblePlanType: string | null,
    price: Stripe.Price,
    billingMode: CATALOG_PRICE_BILLING_MODE_ENUM,
    interval: BILLING_INTERVAL_ENUM | null,
    intervalCount: number | null,
  ): boolean {
    return (
      version.catalogItemId === catalogItemId &&
      version.eligiblePlanType === eligiblePlanType &&
      version.amount === price.unit_amount &&
      version.currency === price.currency &&
      version.billingMode === billingMode &&
      version.interval === interval &&
      version.intervalCount === intervalCount
    );
  }

  private resolveRecurringInterval(
    price: Stripe.Price,
    label: string,
  ): BILLING_INTERVAL_ENUM | null {
    if (price.unit_amount == null) {
      this.logger.warn(
        `El precio ${price.id} del ${label} no tiene unit_amount; no se sincroniza.`,
      );
      return null;
    }
    const raw = price.recurring?.interval;
    if (!raw) {
      this.logger.warn(
        `El precio ${price.id} del ${label} no es recurrente; se ignora.`,
      );
      return null;
    }
    const interval = SUPPORTED_INTERVALS[raw];
    if (!interval) {
      this.logger.warn(
        `El precio ${price.id} usa la periodicidad no soportada '${raw}'; se ignora.`,
      );
      return null;
    }
    return interval;
  }

  private parsePositiveInteger(raw: string | undefined): number | null {
    const value = Number(raw?.trim());
    return Number.isInteger(value) && value > 0 ? value : null;
  }
}
