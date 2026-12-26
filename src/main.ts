import {
  Logger,
  StandardSchemaValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { AppModule, ObserveInstrument } from './app.module.js';
import { trustedClientIp } from './common/utils/client-ip.js';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    instrument: ObserveInstrument,
  });

  const config = app.get(ConfigService);
  const isProduction = config.get<string>('NODE_ENV') === 'production';
  const apiVersion = config.get<string>('API_VERSION') || '1';

  // Needed so rate limiting and audit logs see the real client IP behind a
  // load balancer. Set TRUST_PROXY to the number of proxy hops (default: 1 in
  // production, off otherwise).
  const trustProxy = config.get<string>('TRUST_PROXY');
  if (trustProxy) {
    app.set(
      'trust proxy',
      Number.isNaN(Number(trustProxy)) ? trustProxy : Number(trustProxy),
    );
  } else if (isProduction) {
    app.set('trust proxy', 1);
  }

  // The web frontend calls on behalf of its visitors: with the shared secret it
  // may say who they are, so limits and audit logs are per visitor.
  const proxySecret = config.get<string>('BACKEND_PROXY_SECRET');
  if (proxySecret) {
    app.use(trustedClientIp(proxySecret));
  } else if (isProduction) {
    new Logger('Bootstrap').warn(
      'BACKEND_PROXY_SECRET is not set: everyone behind the web frontend shares one rate limit',
    );
  }

  app.disable('x-powered-by');
  app.use(helmet());

  // Credentialed CORS must never reflect arbitrary origins.
  // Outside production, a missing FRONTEND_URL falls back to the local frontend.
  const frontendUrl =
    config.get<string>('FRONTEND_URL') ||
    (isProduction ? '' : 'http://localhost:3000');
  const allowedOrigins = frontendUrl
    .split(',')
    .map((url) => url.trim())
    .filter(Boolean);
  if (isProduction && allowedOrigins.length === 0) {
    throw new Error(
      'FRONTEND_URL must be set in production (CORS allow-list).',
    );
  }
  app.enableCors({
    origin: allowedOrigins.length > 0 ? allowedOrigins : !isProduction,
    credentials: true,
  });

  app.useGlobalPipes(new StandardSchemaValidationPipe());
  app.setGlobalPrefix('api');
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: apiVersion,
  });

  // Lets in-flight requests finish and closes the DB pool on SIGTERM/SIGINT.
  app.enableShutdownHooks();

  const port = Number(config.get<string>('PORT')) || 5000;
  await app.listen(port);
  new Logger('Bootstrap').log(`Listening on port ${port}`);
}
await bootstrap();
