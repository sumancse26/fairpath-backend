import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { LookupResolver } from '../customers-integration/common/lookup-resolver.service.js';
import { TenantAccessService } from '../customers-integration/common/tenant-access.service.js';
import { OperationsAccessService } from '../operations-allocation/common/operations-access.service.js';
import { RegistryAccessService } from '../registries-rules/common/registry-access.service.js';
import { PaymentJobs } from './jobs/payment-jobs.service.js';
import { RefundSender } from './refunds/refund-sender.service.js';
import { RefundsController } from './refunds/refunds.controller.js';
import { RefundsService } from './refunds/refunds.service.js';
import { BookingCancelService } from './bookings/booking-cancel.service.js';
import { BookingsController } from './bookings/bookings.controller.js';
import { BookingsService } from './bookings/bookings.service.js';
import { LedgerService } from './common/ledger.service.js';
import { StubPaymentGateway } from './common/payment-gateway.js';
import { BkashGateway } from './gateways/bkash.gateway.js';
import { PaymentGateways } from './gateways/payment-gateways.js';
import { SslCommerzGateway } from './gateways/sslcommerz.gateway.js';
import { BkashCallbackController } from './payments/bkash-callback.controller.js';
import { BkashCallbackService } from './payments/bkash-callback.service.js';
import { CheckoutService } from './payments/checkout.service.js';
import { SslCommerzCallbackController } from './payments/sslcommerz-callback.controller.js';
import { SslCommerzCallbackService } from './payments/sslcommerz-callback.service.js';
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
 * settlements. bKash and SSLCommerz each have an adapter and callback routes.
 */
@Module({
  imports: [DatabaseModule],
  exports: [BookingCancelService],
  controllers: [
    BookingsController,
    PaymentsController,
    PaymentWebhookController,
    BkashCallbackController,
    SslCommerzCallbackController,
    RefundsController,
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
    StubPaymentGateway,
    BkashGateway,
    SslCommerzGateway,
    PaymentGateways,
    CheckoutService,
    BkashCallbackService,
    SslCommerzCallbackService,
    RefundSender,
    RefundsService,
    PaymentJobs,
    PaymentCaptureService,
    BookingsService,
    BookingCancelService,
    PaymentsService,
    TicketsService,
    SettlementsService,
  ],
})
export class BookingMoneyModule {}
