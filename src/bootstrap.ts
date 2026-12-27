import { ConsoleLogger, INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import { AppConfig } from './common/config.js';
import { serveWeb } from './web-hosting.js';

/** Builds the HTTP application. Shared by main.ts, the e2e tests and the OpenAPI export. */
export async function createApp(config: AppConfig, opts: { schedule?: boolean; logger?: false } = {}): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config, opts), {
    // JSON lines in production for log shipping; readable text locally.
    logger:
      opts.logger === false
        ? false
        : new ConsoleLogger({ json: config.NODE_ENV === 'production', logLevels: [config.LOG_LEVEL, 'error', 'warn'] }),
    bufferLogs: true,
  });
  app.use(helmet());
  // Indicator feeds can be posted as CSV.
  app.useBodyParser('text', { type: 'text/csv', limit: '2mb' });
  // Identity providers send SCIM requests as application/scim+json.
  app.useBodyParser('json', { type: ['application/json', 'application/scim+json'], limit: '1mb' });
  app.enableCors({
    origin: config.CORS_ORIGINS ? config.CORS_ORIGINS.split(',').map((s) => s.trim()) : false,
    exposedHeaders: ['ETag', 'x-request-id', 'idempotent-replayed'],
  });
  // One origin for the web app and the API (ADR-096).
  if (config.WEB_DIST_DIR) serveWeb(app, config);
  app.setGlobalPrefix('v1', { exclude: ['health', 'health/live', 'health/ready', 'metrics'] });
  app.enableShutdownHooks();
  return app;
}

export function buildOpenApi(app: INestApplication) {
  const doc = new DocumentBuilder()
    .setTitle('ERM platform API')
    .setDescription(
      'Backend API for the enterprise risk management platform. Tenant comes from the token. ' +
        'Errors are application/problem+json. Updates need If-Match with the ETag you read. ' +
        'POSTs accept an Idempotency-Key header.',
    )
    .setVersion('0.1.0')
    .addBearerAuth()
    .build();
  return SwaggerModule.createDocument(app, doc);
}
