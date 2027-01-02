// Core NestJS
import { Module } from '@nestjs/common';
import { join } from 'path';

// Config & Database
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_INTERCEPTOR } from '@nestjs/core';

// App
import { AppService } from './app.service';
import { AppController } from './app.controller';

// Modules
import { UserModule } from './user/user.module';
import { AuthModule } from './auth/auth.module';
import { MongooseModule } from '@nestjs/mongoose';
import { AuditModule } from './audit/audit.module';
import { ThrottlerModule } from '@nestjs/throttler';
import { RequestIpInterceptor } from './common/interceptors/request-ip.interceptor';
import { SharedModule } from './common/shared.module';
import { DocumentModule } from './document/document.module';
import { SignatureModule } from './signature/signature.module';
import { HealthModule } from './health/health.module';
import { AccountModule } from './account/account.module';
import { EfirmaModule } from './efirma/efirma.module';

import { KafkaModule } from './kafka/kafka.module';
import { PaymentsModule } from './payments/payments.module';
import { RolesModule } from './roles/roles.module';
import { EventModule } from './event/event.module';
import { SealModule } from './document/seal/seal.module';
import { IdentityVerificationModule } from './identity-verification/identity-verification.module';
import { WebhooksModule } from './webhooks/webhooks.module';
import { BiometricSignatureModule } from './biometric-signature/biometric-signature.module';
import { GuestAdvancedSignatureModule } from './guest-advanced-signature/guest-advanced-signature.module';
import { PublicSigningModule } from './public-signing/public-signing.module';
import { AuthorizationModule } from './authorization/authorization.module';
import { DirectoryModule } from './directory/directory.module';
import { ApiKeyModule } from './api-key/api-key.module';
import { PlatformModule } from './platform/platform.module';
import { MetricsModule } from './metrics/metrics.module';
import { IntegrationSettingsModule } from './integration-settings/integration-settings.module';
import { OutboundWebhooksModule } from './outbound-webhooks/outbound-webhooks.module';
import { RequestContextModule } from './observability/request-context/request-context.module';
import { IntegrationAccessLogModule } from './observability/integration-access-log/integration-access-log.module';
import { SigningWorkflowsModule } from './signing-workflows/signing-workflows.module';

@Module({
  imports: [
    /** `X-Request-Id` y contexto de correlación; el middleware lo monta `applyRequestContext`. */
    RequestContextModule,
    /** Log JSON `integration.http_request`; el middleware lo monta `applyIntegrationAccessLog`. */
    IntegrationAccessLogModule,
    TypeOrmModule.forRootAsync({
      name: 'default',
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        url: config.get('POSTGRES_DB_URL'),
        type: 'postgres',
        autoLoadEntities: true,
        // El esquema lo gobiernan las migraciones de `src/migrations/`, no la sincronización
        // automática. Con `synchronize: true` TypeORM derivaba el esquema de las entidades en cada
        // arranque: las migraciones no se aplicaban nunca —llegaron a acumularse 21 pendientes, y
        // el enum de eventos se quedó sin `document.collaborator_signed` en las bases construidas
        // desde migraciones— y en un entorno con datos reales podía alterar tablas sin que nadie lo
        // pidiera.
        synchronize: false,
        // Glob de doble extensión porque `nest start` ejecuta `dist/` mientras que la CLI de TypeORM
        // corre sobre `src/`: `__dirname` apunta a la carpeta real en cada caso.
        migrations: [join(__dirname, 'migrations', '*{.ts,.js}')],
        migrationsRun: true,
        /**
         * Una transacción POR migración, igual que en `src/data-source.ts` y por el mismo motivo:
         * `AddFreeBillingProfileStatus` declara `transaction = false` porque Postgres no deja usar
         * un valor de enum recién creado dentro de la misma transacción (55P04).
         *
         * Hay que repetirlo aquí porque este arranque NO pasa por `data-source.ts`: es su propia
         * configuración, y con el modo por defecto (`all`) TypeORM rechaza ese override antes de
         * correr nada —"Migrations ... override the transaction mode, but the global transaction
         * mode is all"— y la aplicación no levanta contra ninguna base que aún tenga esa migración
         * pendiente.
         */
        migrationsTransactionMode: 'each' as const,
      }),
    }),

    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        uri: config.get('MONGO_DB_URL'),
      }),
    }),

    ThrottlerModule.forRoot({
      throttlers: [
        {
          ttl: 60000, // Unidad: ms
          limit: 10,
        },
      ],
    }),

    ConfigModule.forRoot({
      isGlobal: true,
    }),
    AuthModule,
    DocumentModule,
    UserModule,
    AccountModule,
    AuditModule,
    SignatureModule,
    SharedModule,
    HealthModule,
    EfirmaModule,
    KafkaModule,
    PaymentsModule,
    RolesModule,
    EventModule,
    SealModule,
    IdentityVerificationModule,
    WebhooksModule,
    BiometricSignatureModule,
    GuestAdvancedSignatureModule,
    /** Firma pública por invitación (`/sign/:token`): token, código, sesión en cookie y firma. */
    PublicSigningModule,
    AuthorizationModule,
    DirectoryModule,
    ApiKeyModule,
    PlatformModule,
    MetricsModule.forRoot(),
    IntegrationSettingsModule,
    OutboundWebhooksModule,
    /** Firma por lotes (`/signing-batches`), todavía provisional: responde 501. */
    SigningWorkflowsModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_INTERCEPTOR,
      useClass: RequestIpInterceptor,
    },
    SharedModule,
  ],
})
export class AppModule {}
