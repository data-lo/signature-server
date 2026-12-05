import { setTestModuleGraphEnv } from 'src/common/testing/module-graph-env';
import { Global, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import { UserEntity } from 'src/user/entities/user.entity';
import { PersonalInformationEntity } from 'src/user/entities/personal-information.entity';
import { IdentityVerificationModule } from './identity-verification.module';
import { IdentityVerificationEntity } from './entities/identity-verification.entity';
import { IdentityVerificationsController } from './identity-verifications.controller';
import { ProcessDiditVerificationResultUseCase } from './applications/process-didit-verification-result.use-case';
import { UpdateSigningCredentialStatusUseCase } from './applications/update-signing-credential-status.use-case';
import { SigningSetupReminderEntity } from './signing-setup-reminders/signing-setup-reminder.entity';
import { SendSigningSetupRemindersJob } from './signing-setup-reminders/send-signing-setup-reminders.job';

/**
 * Sin `TypeOrmModule.forRoot()` no hay `DataSource`; lo aporta este stub para el servicio de
 * reclamos de los recordatorios (`SigningSetupReminderClaimsService`), que lo inyecta.
 */
@Global()
@Module({
  providers: [
    { provide: getDataSourceToken(), useValue: { query: jest.fn() } },
  ],
  exports: [getDataSourceToken()],
})
class StubDataSourceModule {}

/**
 * Los errores de cableado de Nest sólo aparecen al arrancar la aplicación contra Postgres,
 * Mongo y Redis; sin esta prueba se descubrirían en el despliegue. También fija el contrato
 * hacia afuera: `ProcessDiditVerificationResultUseCase` (que consume el módulo de webhooks) y
 * `UpdateSigningCredentialStatusUseCase` (que consume `SignatureModule`) tienen que ser
 * resolubles.
 */
beforeAll(() => {
  setTestModuleGraphEnv();
});

describe('IdentityVerificationModule', () => {
  it('resuelve su grafo de dependencias y expone los casos de uso que otros módulos consumen', async () => {
    const repositoryStub = {};

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        StubDataSourceModule,
        IdentityVerificationModule,
      ],
    })
      .overrideProvider(getRepositoryToken(IdentityVerificationEntity))
      .useValue(repositoryStub)
      .overrideProvider(getRepositoryToken(UserEntity))
      .useValue(repositoryStub)
      .overrideProvider(getRepositoryToken(PersonalInformationEntity))
      .useValue(repositoryStub)
      .overrideProvider(getRepositoryToken(SigningSetupReminderEntity))
      .useValue(repositoryStub)
      .compile();

    expect(moduleRef.get(IdentityVerificationsController)).toBeDefined();
    expect(moduleRef.get(ProcessDiditVerificationResultUseCase)).toBeDefined();
    expect(moduleRef.get(UpdateSigningCredentialStatusUseCase)).toBeDefined();
    expect(moduleRef.get(SendSigningSetupRemindersJob)).toBeDefined();
  });
});
