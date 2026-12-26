import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { ApiKeysController } from './api-keys/api-keys.controller.js';
import { ApiKeysService } from './api-keys/api-keys.service.js';
import { LookupResolver } from './common/lookup-resolver.service.js';
import { TenantAccessService } from './common/tenant-access.service.js';
import { CustomerSessionController } from './customer-auth/customer-session.controller.js';
import { CustomerAuthController } from './customer-auth/customer-auth.controller.js';
import { CustomerAuthService } from './customer-auth/customer-auth.service.js';
import { CustomerJwtProvider } from './customer-auth/customer-jwt.provider.js';
import { StaffOrCustomerProvider } from './customer-auth/staff-or-customer.provider.js';
import { CustomerTokenService } from './customer-auth/customer-token.service.js';
import { TenantResolver } from './customer-auth/tenant-resolver.service.js';
import { CustomersController } from './customers/customers.controller.js';
import { CustomersService } from './customers/customers.service.js';
import { InMemoryOtpStore, OtpStore } from './otp/otp.store.js';
import { EmailOtpSender, OtpSender } from './otp/otp.sender.js';
import { WebhooksController } from './webhooks/webhooks.controller.js';
import { WebhooksService } from './webhooks/webhooks.service.js';

@Module({
  imports: [DatabaseModule],
  controllers: [
    CustomerAuthController,
    CustomerSessionController,
    CustomersController,
    ApiKeysController,
    WebhooksController,
  ],
  providers: [
    CustomerAuthService,
    CustomerTokenService,
    CustomerJwtProvider,
    StaffOrCustomerProvider,
    TenantResolver,
    CustomersService,
    ApiKeysService,
    WebhooksService,
    LookupResolver,
    TenantAccessService,
    { provide: OtpStore, useClass: InMemoryOtpStore },
    { provide: OtpSender, useClass: EmailOtpSender },
  ],
  // The token providers are needed wherever a customer route is declared.
  exports: [CustomerAuthService, CustomerTokenService],
})
export class CustomersIntegrationModule {}
