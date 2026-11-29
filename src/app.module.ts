import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import {
  AuthenticationGuard,
  AuthenticationModule,
  type AuthenticationModuleOptions,
} from '@nestjs/authentication';
import { createObserveModule } from '@nestjs/observe';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { DatabaseModule } from './database/database.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard.js';
import { TransformResponseInterceptor } from './common/interceptors/transform-response.interceptor.js';
import { HttpExceptionFilter } from './common/filters/http-exception.filter.js';
import { TenantsModule } from './modules/tenancy-access/tenants/tenants.module.js';
import { StaffUsersModule } from './modules/tenancy-access/staff-users/staff-users.module.js';
import { ApprovalRequestsModule } from './modules/tenancy-access/approval-requests/approval-requests.module.js';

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
        const key =
          config.get<string>('JWT_SECRET') ||
          'kHdshyryGYTRWE@dhf*hdf#dfgh&*sSHHGJSgwelfgUYUWEfd';
        const issuer = config.get<string>('JWT_ISSUER') || undefined;
        const ttl = (config.get<string>('JWT_EXPIRES_IN') || '15m') as any;
        const refreshTtl = (config.get<string>('JWT_REFRESH_EXPIRES_IN') ||
          '7d') as any;

        return {
          accessToken: {
            key,
            ...(issuer ? { issuer } : {}),
            ttl,
          },
          refreshToken: {
            ttl: refreshTtl,
          },
          allowInMemoryStorage: true,
        };
      },
    }),
    DatabaseModule,
    AuthModule,
    TenantsModule,
    StaffUsersModule,
    ApprovalRequestsModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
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
