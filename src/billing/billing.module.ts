import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccountEntity } from 'src/account/entities/account.entity';
import { UserEntity } from 'src/user/entities/user.entity';
import { PaymentsModule } from 'src/payments/payments.module';
import { PlanEntity } from './catalog/plan.entity';
import { CatalogItemEntity } from './catalog/catalog-item.entity';
import { CatalogPriceEntity } from './catalog/catalog-price.entity';
import { CatalogItemScopeEntity } from './catalog/catalog-item-scope.entity';
import { CreditPackEntity } from './catalog/credit-pack.entity';
import { BillingProfileEntity } from './profiles/billing-profile.entity';
import { CheckoutOrderEntity } from './checkout/checkout-order.entity';
import { CreditLotEntity } from './credits/credit-lot.entity';
import { DocumentCreditConsumptionEntity } from './credits/document-credit-consumption.entity';
import { CatalogSyncService } from './catalog/catalog-sync.service';
import { BillingCatalogService } from './catalog/billing-catalog.service';
import { InternalPlanDescriptionsController } from './catalog/internal-plan-descriptions.controller';
import { UpdatePlanDescriptionsUseCase } from './catalog/update-plan-descriptions.use-case';
import { CheckoutOrderService } from './checkout/checkout-order.service';
import { CreateSubscriptionCheckoutUseCase } from './checkout/create-subscription-checkout.use-case';
import { CreateDocumentCreditCheckoutUseCase } from './checkout/create-document-credit-checkout.use-case';
import { StripeCustomerService } from './profiles/stripe-customer.service';
import { GetAvailableCreditOffersUseCase } from './credits/get-available-credit-offers.use-case';
import { RegisterDocumentCreditPurchaseUseCase } from './credits/register-document-credit-purchase.use-case';
import { BillingEntitlementsModule } from './entitlements/billing-entitlements.module';
import { ConsumeDocumentCreditUseCase } from './credits/consume-document-credit.use-case';
import { SubscriptionBillingService } from './subscriptions/subscription-billing.service';
import { SubscriptionBillingHistoryEntity } from './subscriptions/subscription-billing-history.entity';
import { RegisterSubscriptionBillingUseCase } from './subscriptions/register-subscription-billing.use-case';
import { RegisterManualSubscriptionBillingUseCase } from './subscriptions/register-manual-subscription-billing.use-case';
import { CancelSubscriptionUseCase } from './subscriptions/cancel-subscription.use-case';
import { ResumeSubscriptionUseCase } from './subscriptions/resume-subscription.use-case';
import { FinalizeSubscriptionFromStripeUseCase } from './subscriptions/finalize-subscription-from-stripe.use-case';
import { InternalSubscriptionBillingController } from './subscriptions/internal-subscription-billing.controller';
import { CreditLedgerEntryEntity } from './credits/credit-ledger-entry.entity';
import { CreditReservationEntity } from './credits/credit-reservation.entity';
import { CreditReservationService } from './credits/credit-reservation.service';
import { ReserveDocumentCreditUseCase } from './credits/reserve-document-credit.use-case';
import { ReserveBiometricSignatureCreditsUseCase } from './credits/reserve-biometric-signature-credits.use-case';
import { AssertBiometricCreditsAvailableUseCase } from './credits/assert-biometric-credits-available.use-case';
import { CloseBiometricReservationsUseCase } from './credits/close-biometric-reservations.use-case';
import { FinalizeBiometricSignatureCreditsUseCase } from './credits/finalize-biometric-signature-credits.use-case';
import { ReleaseExpiredCreditReservationsUseCase } from './credits/release-expired-credit-reservations.use-case';
import { ReleaseExpiredCreditReservationsJob } from './credits/release-expired-credit-reservations.job';
import { BillingTaxDetailsEntity } from './tax-details/billing-tax-details.entity';
import { BillingTaxDetailsController } from './tax-details/billing-tax-details.controller';
import { InternalBillingTaxDetailsController } from './tax-details/internal-billing-tax-details.controller';
import { GetBillingTaxDetailsUseCase } from './tax-details/get-billing-tax-details.use-case';
import { CreateBillingTaxDetailsUseCase } from './tax-details/create-billing-tax-details.use-case';
import { ReplaceBillingTaxDetailsUseCase } from './tax-details/replace-billing-tax-details.use-case';
import { GetBillingProfileTaxDetailsUseCase } from './tax-details/get-billing-profile-tax-details.use-case';

/**
 * Dominio de facturación: catálogo comercial, perfiles, órdenes de compra y saldo de documentos.
 *
 * Registra TODAS las entidades del directorio y no sólo las que hoy se inyectan porque con
 * `autoLoadEntities: true` (ver `app.module.ts`) TypeORM únicamente carga el metadata de una
 * entidad si algún `forFeature()` la nombra — que exista su archivo `.entity.ts` no basta. Las
 * relaciones entre ellas (`checkout_orders → catalog_prices`, `credit_lots ← checkout_orders`,
 * `catalog_items → plans/credit_packs`) revientan al construir el grafo si alguna falta,
 * aunque nadie la inyecte.
 *
 * `forwardRef` con `PaymentsModule`: ambos se necesitan mutuamente. Billing usa el adaptador de
 * Stripe (`StripePaymentService`) para abrir el checkout, y payments usa los handlers de
 * billing desde su router de webhooks. La alternativa —sacar el adaptador a un tercer módulo— es
 * una reorganización mayor de `payments` que no toca a esta historia.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      PlanEntity,
      CatalogItemEntity,
      CatalogPriceEntity,
      CatalogItemScopeEntity,
      CreditPackEntity,
      BillingProfileEntity,
      CheckoutOrderEntity,
      CreditLotEntity,
      DocumentCreditConsumptionEntity,
      CreditLedgerEntryEntity,
      CreditReservationEntity,
      SubscriptionBillingHistoryEntity,
      BillingTaxDetailsEntity,
      // Sólo para comprobar la membresía de la cuenta activa (ver `BillingOwnerService`);
      // este módulo nunca escribe en `accounts`.
      AccountEntity,
      // Sólo para comprobar que el autor de un cobro manual exista y siga activo (ver
      // `RegisterManualSubscriptionBillingUseCase`); este módulo nunca escribe en `users`.
      UserEntity,
    ]),
    forwardRef(() => PaymentsModule),
    /**
     * De acá salen `BillingOwnerService`, `GetBillingAccessUseCase` y `AssertPlanActionUseCase`,
     * que se movieron a su propio módulo para que quien sólo necesita autorizar una acción no
     * tenga que importar éste con Stripe dentro. Se re-exporta más abajo para no romper a quien
     * ya los inyectaba importando `BillingModule`.
     */
    BillingEntitlementsModule,
  ],
  controllers: [
    InternalSubscriptionBillingController,
    InternalPlanDescriptionsController,
    BillingTaxDetailsController,
    InternalBillingTaxDetailsController,
  ],
  providers: [
    CatalogSyncService,
    BillingCatalogService,
    UpdatePlanDescriptionsUseCase,
    StripeCustomerService,
    CheckoutOrderService,
    CreateSubscriptionCheckoutUseCase,
    CreateDocumentCreditCheckoutUseCase,
    GetAvailableCreditOffersUseCase,
    RegisterDocumentCreditPurchaseUseCase,
    ConsumeDocumentCreditUseCase,
    SubscriptionBillingService,
    RegisterSubscriptionBillingUseCase,
    RegisterManualSubscriptionBillingUseCase,
    CancelSubscriptionUseCase,
    ResumeSubscriptionUseCase,
    FinalizeSubscriptionFromStripeUseCase,
    /**
     * Reservas de créditos (documento biométrico e intento de Didit). El servicio es técnico y sólo
     * lo usan estos casos de uso; no se exporta para que ningún módulo cobre por fuera de ellos.
     */
    CreditReservationService,
    ReserveDocumentCreditUseCase,
    ReserveBiometricSignatureCreditsUseCase,
    AssertBiometricCreditsAvailableUseCase,
    CloseBiometricReservationsUseCase,
    FinalizeBiometricSignatureCreditsUseCase,
    ReleaseExpiredCreditReservationsUseCase,
    ReleaseExpiredCreditReservationsJob,
    // Datos fiscales: captura del cliente y consulta interna para facturar a mano.
    GetBillingTaxDetailsUseCase,
    CreateBillingTaxDetailsUseCase,
    ReplaceBillingTaxDetailsUseCase,
    GetBillingProfileTaxDetailsUseCase,
  ],
  exports: [
    BillingEntitlementsModule,
    CatalogSyncService,
    BillingCatalogService,
    StripeCustomerService,
    CheckoutOrderService,
    CreateSubscriptionCheckoutUseCase,
    CreateDocumentCreditCheckoutUseCase,
    GetAvailableCreditOffersUseCase,
    RegisterDocumentCreditPurchaseUseCase,
    ConsumeDocumentCreditUseCase,
    SubscriptionBillingService,
    RegisterSubscriptionBillingUseCase,
    RegisterManualSubscriptionBillingUseCase,
    CancelSubscriptionUseCase,
    ResumeSubscriptionUseCase,
    FinalizeSubscriptionFromStripeUseCase,
    // `DocumentModule` (alta, rechazo y cancelación) y `BiometricSignatureModule` (sesión y webhook).
    ReserveDocumentCreditUseCase,
    ReserveBiometricSignatureCreditsUseCase,
    // `DocumentModule`: saldo biométrico antes de crear un documento con firmantes biométricos.
    AssertBiometricCreditsAvailableUseCase,
    // `DocumentService`: consume las biométricas en la misma transacción que marca SIGNED.
    CloseBiometricReservationsUseCase,
    FinalizeBiometricSignatureCreditsUseCase,
  ],
})
export class BillingModule {}
