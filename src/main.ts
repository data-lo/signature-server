import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { ConsoleLogger, ValidationPipe } from '@nestjs/common';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { ensureKafkaTopics } from './kafka/ensure-kafka-topics';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';

import { setupSwaggerDocs } from './swagger/setup-swagger-docs';
import { MulterExceptionFilter } from './common/filters/multer-exception.filter';
import { applyDiditWebhookBodyParser } from './webhooks/didit/didit-webhook-body-parser';
import { frontendBaseUrl } from './common/utils/frontend-url.util';
import { applyGlobalApiPrefix } from './common/constants/api-prefix.constants';
import { applyRequestContext } from './observability/request-context/request-context.module';
import { applyIntegrationAccessLog } from './observability/integration-access-log/integration-access-log.module';
import { REQUEST_ID_HEADER } from './observability/request-context/request-context.constants';

process.env.KAFKAJS_NO_PARTITIONER_WARNING = '1';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: new ConsoleLogger(),
    rawBody: true,
  });

  // Primer middleware de Express: abre el contexto de correlación y fija `X-Request-Id` antes que
  // los parsers de body, el ruteo, los middleware de módulo, los guards y los interceptores, para
  // que el header salga también en los 401/403, 422, 429 y 500 que ellos respondan.
  applyRequestContext(app);
  // Segundo: un log de acceso por petición a `/api/v1/integration/*`, también de lo que rechazan
  // los parsers, el ruteo y los guards. Necesita el `requestId` que acaba de abrirse.
  applyIntegrationAccessLog(app);

  // El versionado vive acá y no dentro de cada `@Controller()`: ver
  // `api-prefix.constants.ts` para el prefijo, las exclusiones y por qué.
  // Tiene que ir ANTES de `SwaggerModule.createDocument`, que lee las rutas ya
  // resueltas — si se llamara después, el Swagger publicaría las rutas sin prefijo.
  applyGlobalApiPrefix(app);
  applyDiditWebhookBodyParser(app);

  // `frontendBaseUrl()` y no `process.env.FRONTEND_URL` crudo: el header `Origin` que manda el
  // navegador nunca lleva diagonal final, así que un `https://app.ejemplo.com/` configurado en el
  // despliegue no casaba con `https://app.ejemplo.com` y el navegador bloqueaba cada petición sin
  // que el servidor registrara ningún error — un fallo mudo y difícil de rastrear desde acá.
  app.enableCors({
    origin: frontendBaseUrl(),
    // Sin esto el navegador oculta `X-Request-Id` al JavaScript del frontend, que lo necesita para
    // que soporte pueda rastrear una petición fallida.
    exposedHeaders: [REQUEST_ID_HEADER],
  });

  // Conexión del Microservicio Kafka (Consumer)
  const kafkaClient = {
    clientId: process.env.KAFKA_CLIENT_ID ?? 'signature-server',
    brokers: [process.env.KAFKA_BROKER ?? 'localhost:9094'],
  };
  app.connectMicroservice<MicroserviceOptions>({
    transport: Transport.KAFKA,
    options: {
      client: kafkaClient,
      consumer: {
        groupId:
          process.env.KAFKA_CONSUMER_GROUP_ID ?? 'signature-server-consumer',
      },
    },
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
    }),
  );

  const { httpAdapter } = app.get(HttpAdapterHost);
  app.useGlobalFilters(new MulterExceptionFilter(httpAdapter));

  // Swagger general siempre; el de la API de integración sólo con ENABLE_INTEGRATION_SWAGGER=true
  // (desactivado en producción). Ver `setupSwaggerDocs`.
  setupSwaggerDocs(app);

  await app.listen(process.env.BACKEND_PORT ?? 3000);
  // Antes de suscribirse: un tópico suscrito que no existe tumba el primer arranque.
  await ensureKafkaTopics(kafkaClient);
  await app.startAllMicroservices();
}
bootstrap();
