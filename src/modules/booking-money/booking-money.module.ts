import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { LookupResolver } from '../customers-integration/common/lookup-resolver.service.js';
import { TenantAccessService } from '../customers-integration/common/tenant-access.service.js';
import { OperationsAccessService } from '../operations-allocation/common/operations-access.service.js';
import { RegistryAccessService } from '../registries-rules/common/registry-access.service.js';
import { BookingCancelService } from './bookings/booking-cancel.service.js';
import { BookingsController } from './bookings/bookings.controller.js';
import { BookingsService } from './bookings/bookings.service.js';
import { LedgerService } from './common/ledger.service.js';
import {
  PaymentGateway,
  StubPaymentGateway,
} from './common/payment-gateway.js';
import { TicketSigner } from './common/ticket-signer.js';
import { PaymentCaptureService } from './payments/payment-capture.service.js';
import {
  PaymentsController,
  PaymentWebhookController,
} from './payments/payments.controller.js';
import { PaymentsService } from './payments/payments.service.js';
import { SettlementsController } from './settlements/settlements.controller.js';
import { SettlementsService } from './settlements/settlements.service.js';
import { TicketsController } from './tickets/tickets.controller.js';
import { TicketsService } from './tickets/tickets.service.js';

/**
 * Cluster F: bookings, payments, tickets, cancellation and refunds, and
 * settlements. Swap `StubPaymentGateway` for a real provider adapter.
 */
@Module({
  imports: [DatabaseModule],
  controllers: [
    BookingsController,
    PaymentsController,
    PaymentWebhookController,
    TicketsController,
    SettlementsController,
  ],
  providers: [
    LookupResolver,
    TenantAccessService,
    RegistryAccessService,
    OperationsAccessService,
    LedgerService,
    TicketSigner,
    { provide: PaymentGateway, useClass: StubPaymentGateway },
    PaymentCaptureService,
    BookingsService,
    BookingCancelService,
    PaymentsService,
    TicketsService,
    SettlementsService,
  ],
})
export class BookingMoneyModule {}
