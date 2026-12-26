import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ConfigModule, ConfigService } from '@nestjs/config';
import {
  AuthenticationGuard,
  AuthenticationModule,
  type AuthenticationModuleOptions,
  type Duration,
} from '@nestjs/authentication';
import { createObserveModule } from '@nestjs/observe';
import { MailModule } from '@nestjs/mail';
import { buildMailOptions } from './config/mail.config.js';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { HealthController } from './health/health.controller.js';
import { DatabaseModule } from './database/database.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { readTokenLifetimes } from './modules/auth/auth-settings.js';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard.js';
import { TransformResponseInterceptor } from './common/interceptors/transform-response.interceptor.js';
import { HttpExceptionFilter } from './common/filters/http-exception.filter.js';
import { TenantsModule } from './modules/tenancy-access/tenants/tenants.module.js';
import { StaffUsersModule } from './modules/tenancy-access/staff-users/staff-users.module.js';
import { ApprovalRequestsModule } from './modules/tenancy-access/approval-requests/approval-requests.module.js';
import { FeatureAccessModule } from './modules/tenancy-access/feature-access/feature-access.module.js';
import { DashboardModule } from './modules/operations-allocation/dashboard/dashboard.module.js';
import { CatalogModule } from './modules/catalog/catalog.module.js';
import { OperationsAllocationModule } from './modules/operations-allocation/operations-allocation.module.js';
import { BookingMoneyModule } from './modules/booking-money/booking-money.module.js';
import { SupplierIntegrationModule } from './modules/supplier-integration/supplier-integration.module.js';
import { CrewManagementModule } from './modules/crew-management/crew-management.module.js';
import { LocationsModule } from './modules/catalog/locations/locations.module.js';
import { LookupsModule } from './modules/lookups/lookups.module.js';
import { CustomersIntegrationModule } from './modules/customers-integration/customers-integration.module.js';
import { MarketplaceModule } from './modules/marketplace/marketplace.module.js';
import { RegistriesRulesModule } from './modules/registries-rules/registries-rules.module.js';

const MIN_JWT_SECRET_LENGTH = 32;

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: '.env',
    }),
    ObserveModule.forRoot({
      enabled: Boolean(
        process.env.OBSERVE_APP_KEY &&
        process.env.OBSERVE_APP_SECRET &&
        process.env.OBSERVE_APP_KEY !== 'YOUR_APP_KEY',
      ),
      appKey: process.env.OBSERVE_APP_KEY,
      appSecret: process.env.OBSERVE_APP_SECRET,
      serviceId: 'fairpath-backend',
    }),
    AuthenticationModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService): AuthenticationModuleOptions => {
        // No fallback: a default signing key would let anyone forge tokens.
        const key = config.getOrThrow<string>('JWT_SECRET');
        if (key.length < MIN_JWT_SECRET_LENGTH) {
          throw new Error(
            `JWT_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters long`,
          );
        }
        const issuer = config.get<string>('JWT_ISSUER') || undefined;
        const { accessTtl, refreshTtl, refreshAbsoluteTtl } =
          readTokenLifetimes(config);

        return {
          accessToken: {
            key,
            ...(issuer ? { issuer } : {}),
            ttl: accessTtl as Duration,
          },
          refreshToken: {
            ttl: refreshTtl as Duration,
            absoluteTtl: refreshAbsoluteTtl as Duration,
          },
        };
      },
    }),
    // Global: `Mailer` can be injected anywhere. Transport comes from SMTP_URL.
    MailModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => buildMailOptions(config),
    }),
    // Global per-IP limit; sensitive routes (login) tighten it with @Throttle.
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        throttlers: [
          {
            ttl: Number(config.get('THROTTLE_TTL_MS')) || 60_000,
            limit: Number(config.get('THROTTLE_LIMIT')) || 120,
          },
        ],
      }),
    }),
    // Runs the @Interval jobs (payment and refund follow-up).
    ScheduleModule.forRoot(),
    DatabaseModule,
    AuthModule,
    TenantsModule,
    StaffUsersModule,
    ApprovalRequestsModule,
    FeatureAccessModule,
    LocationsModule,
    CatalogModule,
    OperationsAllocationModule,
    DashboardModule,
    BookingMoneyModule,
    SupplierIntegrationModule,
    CrewManagementModule,
    LookupsModule,
    CustomersIntegrationModule,
    MarketplaceModule,
    RegistriesRulesModule,
  ],
  controllers: [AppController, HealthController],
  providers: [
    AppService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    {
      provide: AuthenticationGuard,
      useClass: JwtAuthGuard,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: TransformResponseInterceptor,
    },
    {
      provide: APP_FILTER,
      useClass: HttpExceptionFilter,
    },
  ],
})
export class AppModule {}
