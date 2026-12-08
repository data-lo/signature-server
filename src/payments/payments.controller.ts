import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ActiveAccountId } from 'src/auth/decorators/active-account-id.decorator';
import { CurrentUser } from 'src/auth/decorators/current-user.decorator';
import { JwtPayload } from 'src/auth/interfaces/jwt-payload.interface';
import { RequirePermission } from 'src/authorization/decorators/require-permission.decorator';
import { ACTION_KEY_ENUM } from 'src/roles/enums/action-key.enum';
import { RESOURCE_KEY_ENUM } from 'src/roles/enums/resource-key.enum';
import { BaseResponse } from 'src/interfaces/api-response.dto';
import { CreateSubscriptionCheckoutUseCase } from 'src/billing/checkout/create-subscription-checkout.use-case';
import { CreateDocumentCreditCheckoutUseCase } from 'src/billing/checkout/create-document-credit-checkout.use-case';
import type { DocumentCreditCheckoutResponse } from 'src/billing/checkout/create-document-credit-checkout.use-case';
import { GetAvailableCreditOffersUseCase } from 'src/billing/credits/get-available-credit-offers.use-case';
import {
  toLegacyDocumentCreditOffers,
  type AvailableCreditOffersResponse,
  type LegacyDocumentCreditOfferResponse,
} from 'src/billing/credits/credit-offer.interface';
import { CancelSubscriptionUseCase } from 'src/billing/subscriptions/cancel-subscription.use-case';
import { ResumeSubscriptionUseCase } from 'src/billing/subscriptions/resume-subscription.use-case';
import type { SubscriptionScheduleResponse } from 'src/billing/subscriptions/subscription-schedule.interface';
import { GetBillingAccessUseCase } from 'src/billing/entitlements/get-billing-access.use-case';
import type { BillingAccessResponse } from 'src/billing/entitlements/plan-entitlements.types';
import { GetPublicStripePlansUseCase } from './applications/get-public-stripe-plans.use-case';
import { CreateCheckoutSessionDto } from './dto/create-checkout-session.dto';
import { CheckoutSessionResponse } from './interfaces/checkout-session-response.interface';
import { PaymentServiceResponse } from './interfaces/payment-service-response.interface';
import { ApiGetPaymentServices } from './docs/api-get-payment-services.docs';
import { ApiCreateCheckoutSession } from './docs/api-create-checkout-session.docs';
import { ApiGetBillingState } from './docs/api-get-billing-state.docs';
import { ApiCancelSubscription } from './docs/api-cancel-subscription.docs';
import { ApiResumeSubscription } from './docs/api-resume-subscription.docs';
import { ApiGetCreditOffers } from './docs/api-get-credit-offers.docs';
import { ApiGetDocumentCreditOffers } from './docs/api-get-document-credit-offers.docs';
import { ApiCreateDocumentCreditCheckout } from './docs/api-create-document-credit-checkout.docs';
import { CreateDocumentCreditCheckoutDto } from './dto/create-document-credit-checkout.dto';

/**
 * Endpoints autenticados del catálogo y la compra.
 *
 * El controller sólo traduce HTTP: cada endpoint delega en un caso de uso de `applications/`.
 * Acá NO llega el resultado del pago — eso entra por webhook firmado, en su propio controller.
 */
@ApiTags('Payments')
@ApiBearerAuth('access-token')
@Controller('payments')
export class PaymentsController {
  constructor(
    private readonly getPublicStripePlans: GetPublicStripePlansUseCase,
    private readonly createSubscriptionCheckout: CreateSubscriptionCheckoutUseCase,
    private readonly getBillingAccess: GetBillingAccessUseCase,
    private readonly getCreditOffers: GetAvailableCreditOffersUseCase,
    private readonly createDocumentCreditCheckout: CreateDocumentCreditCheckoutUseCase,
    private readonly cancelSubscription: CancelSubscriptionUseCase,
    private readonly resumeSubscription: ResumeSubscriptionUseCase,
  ) {}

  /**
   * Catálogo público de planes. Conserva la ruta `services` que ya consume el frontend: lo que
   * cambió es qué devuelve —sólo productos marcados como plan visible en Stripe— y que la
   * respuesta se sirve desde Redis mientras el TTL siga vigente.
   */
  /**
   * Sin `@RequirePermission`: es el catálogo de lo que se puede comprar, igual para cualquiera y
   * sin cuenta activa de por medio. Exigir `BILLING.READ` aquí impediría ver los planes justo a
   * quien todavía no tiene ninguno.
   */
  @Get('services')
  @ApiGetPaymentServices()
  async services(): Promise<BaseResponse<PaymentServiceResponse[]>> {
    return {
      success: true,
      message: 'Planes obtenidos correctamente',
      data: await this.getPublicStripePlans.execute(),
    };
  }

  /**
   * La sesión se crea acá y sólo acá: el catálogo no devuelve URLs de pago porque caducan y
   * cada una cuesta una llamada al proveedor.
   *
   * `X-Account-Id` no es opcional: determina a quién se le factura (a la persona o a la
   * organización entera) y, con ello, qué perfil recibe el saldo de documentos. Se valida dentro
   * del caso de uso que el usuario autenticado pertenezca de verdad a esa cuenta.
   */
  @Post('checkout-sessions')
  @ApiCreateCheckoutSession()
  @RequirePermission(RESOURCE_KEY_ENUM.BILLING, ACTION_KEY_ENUM.MANAGE)
  async checkoutSessions(
    @CurrentUser() user: JwtPayload,
    @ActiveAccountId() accountId: string,
    @Body() dto: CreateCheckoutSessionDto,
  ): Promise<BaseResponse<CheckoutSessionResponse>> {
    return {
      success: true,
      message: 'Sesión de Checkout creada correctamente',
      data: await this.createSubscriptionCheckout.execute({
        userId: user.sub,
        email: user.email,
        accountId,
        priceId: dto.priceId,
      }),
    };
  }

  /**
   * La oferta de cada tipo de crédito (`document`, `biometric`) que la cuenta activa puede comprar,
   * según su plan vigente. Las dos llaves siempre llegan; `null` = sin oferta de ese tipo.
   *
   * Vive junto al resto del catálogo y la compra, y no bajo `billing/`, porque es exactamente eso:
   * el catálogo que se le puede vender a quien pregunta. La historia proponía `/billing/...`, pero
   * hoy no hay ningún controller público de `billing` —sólo el interno de periodos— y abrir uno
   * para un GET dejaría la misma funcionalidad repartida entre dos rutas base.
   *
   * Lleva `X-Account-Id` porque el plan es de la CUENTA activa: el mismo usuario ve ofertas
   * distintas según esté trabajando en su cuenta personal o en una organización.
   */
  @Get('credit-offers')
  @ApiGetCreditOffers()
  @RequirePermission(RESOURCE_KEY_ENUM.BILLING, ACTION_KEY_ENUM.READ)
  async creditOffers(
    @CurrentUser() user: JwtPayload,
    @ActiveAccountId() accountId: string,
  ): Promise<BaseResponse<AvailableCreditOffersResponse>> {
    return {
      success: true,
      message: 'Ofertas de créditos obtenidas correctamente',
      data: await this.getCreditOffers.execute({
        userId: user.sub,
        accountId,
      }),
    };
  }

  /**
   * Las mismas ofertas que `credit-offers`, aplanadas en el arreglo del contrato anterior.
   *
   * @deprecated Sólo para la versión de la app que aún llama a esta ruta. Retirar cuando la app
   *   desplegada use `GET /payments/credit-offers`.
   */
  @Get('document-credit-offers')
  @ApiGetDocumentCreditOffers()
  @RequirePermission(RESOURCE_KEY_ENUM.BILLING, ACTION_KEY_ENUM.READ)
  async documentCreditOffers(
    @CurrentUser() user: JwtPayload,
    @ActiveAccountId() accountId: string,
  ): Promise<BaseResponse<LegacyDocumentCreditOfferResponse[]>> {
    const offers = await this.getCreditOffers.execute({
      userId: user.sub,
      accountId,
    });
    return {
      success: true,
      message: 'Paquetes de documentos obtenidos correctamente',
      data: toLegacyDocumentCreditOffers(offers),
    };
  }

  /**
   * Abre el Checkout para comprar uno de esos paquetes.
   *
   * Recibe el id del catálogo LOCAL y no un `price_...`: el precio de Stripe lo resuelve el
   * servidor a partir de la fila validada, de modo que el cliente no puede elegir qué se cobra.
   *
   * La cantidad sí la elige el cliente, pero sólo multiplica ese precio: el caso de uso la valida
   * (entero, de 1 a `MAX_DOCUMENT_CREDITS_PER_PURCHASE`) y calcula el importe total.
   */
  @Post('document-credits/checkout')
  @ApiCreateDocumentCreditCheckout()
  @RequirePermission(RESOURCE_KEY_ENUM.BILLING, ACTION_KEY_ENUM.MANAGE)
  async documentCreditsCheckout(
    @CurrentUser() user: JwtPayload,
    @ActiveAccountId() accountId: string,
    @Body() dto: CreateDocumentCreditCheckoutDto,
  ): Promise<BaseResponse<DocumentCreditCheckoutResponse>> {
    return {
      success: true,
      message: 'Sesión de Checkout creada correctamente',
      data: await this.createDocumentCreditCheckout.execute({
        userId: user.sub,
        email: user.email,
        accountId,
        catalogPriceId: dto.catalogPriceId,
        quantity: dto.quantity,
      }),
    };
  }

  /**
   * Estado comercial de la cuenta activa: suscripción, saldo, beneficios y límites.
   *
   * **Es la fuente única del frontend**, y responde las cuatro cosas juntas porque juntas se
   * usan: una pantalla que supiera el plan pero no el saldo dibujaría un botón de "crear
   * documento" que el backend va a rechazar. Sustituyó a `GET /subscription`, que ya se retiró:
   * con las dos había que hacer dos consultas al MISMO `billing_profile`, con dos cachés que
   * podían mostrar dos verdades distintas del mismo perfil.
   *
   * Lleva `X-Account-Id` por el mismo motivo que el checkout, y no por simetría: un usuario con
   * cuenta personal y organización tiene DOS estados de facturación distintos a la vez, y cuál
   * de los dos se responde depende de en cuál esté trabajando. Sin el header no habría forma de
   * saberlo.
   *
   * **`actions` y `limits` NO autorizan.** Son para dibujar: habilitar, ocultar, ofrecer la
   * mejora. Cada acción protegida se vuelve a validar en su propio endpoint contra el mismo mapa
   * (ver `AssertPlanActionUseCase`), porque nada obliga a un cliente a pasar por acá antes.
   */
  @Get('billing-state')
  @ApiGetBillingState()
  @RequirePermission(RESOURCE_KEY_ENUM.BILLING, ACTION_KEY_ENUM.READ)
  async billingState(
    @CurrentUser() user: JwtPayload,
    @ActiveAccountId() accountId: string,
  ): Promise<BaseResponse<BillingAccessResponse>> {
    return {
      success: true,
      message: 'Estado de facturación obtenido correctamente',
      data: await this.getBillingAccess.execute({
        userId: user.sub,
        accountId,
      }),
    };
  }

  /**
   * Programa la baja de la suscripción de la cuenta activa.
   *
   * `POST` y no `DELETE` porque no se borra ni se termina nada: se AGENDA un cambio para una
   * fecha futura y la suscripción sigue exactamente igual de viva hasta que llegue. Un `DELETE`
   * prometería lo contrario de lo que hace.
   *
   * Sin cuerpo: no hay nada que elegir. Qué suscripción se cancela lo determina por completo la
   * cuenta activa del header, igual que en el checkout — y por el mismo motivo, que es quién paga.
   */
  @Post('subscription/cancel')
  @ApiCancelSubscription()
  @RequirePermission(RESOURCE_KEY_ENUM.BILLING, ACTION_KEY_ENUM.MANAGE)
  async cancelSubscriptionAtPeriodEnd(
    @CurrentUser() user: JwtPayload,
    @ActiveAccountId() accountId: string,
  ): Promise<BaseResponse<SubscriptionScheduleResponse>> {
    return {
      success: true,
      message: 'Tu suscripción no se renovará al terminar el periodo vigente',
      data: await this.cancelSubscription.execute({
        userId: user.sub,
        accountId,
      }),
    };
  }

  /**
   * Deshace la baja programada. Es el camino de vuelta de la cancelación, y sin él quien se da de
   * baja por error queda encerrado: no puede cancelar (ya está programada) ni contratar (el perfil
   * sigue ACTIVE y el checkout lo rechaza con 409).
   */
  @Post('subscription/resume')
  @ApiResumeSubscription()
  @RequirePermission(RESOURCE_KEY_ENUM.BILLING, ACTION_KEY_ENUM.MANAGE)
  async resumeSubscriptionRenewal(
    @CurrentUser() user: JwtPayload,
    @ActiveAccountId() accountId: string,
  ): Promise<BaseResponse<SubscriptionScheduleResponse>> {
    return {
      success: true,
      message: 'Tu suscripción volverá a renovarse automáticamente',
      data: await this.resumeSubscription.execute({
        userId: user.sub,
        accountId,
      }),
    };
  }
}
