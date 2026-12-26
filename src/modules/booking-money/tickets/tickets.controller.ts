import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { Public } from '../../../common/decorators/public.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import { TenantScope } from '../../catalog/common/tenant-scope.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import {
  boardTicketSchema,
  ticketNoSchema,
  ticketQrSchema,
} from '../dto/booking.dto.js';
import { TicketsService } from './tickets.service.js';

@Controller('tickets')
export class TicketsController {
  constructor(private readonly tickets: TicketsService) {}

  /**
   * Anyone holding a ticket (or a gate scanner) may check it. No traveler data
   * and never the QR itself, which is what proves a ticket is genuine.
   */
  @Get(':ticketNo/verify')
  @Public()
  // A gate calls this twice per passenger, often many gates behind one address.
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @ResponseMessage('Ticket verified')
  verify(
    @Param('ticketNo', { schema: ticketNoSchema }) ticketNo: string,
    @Query('qr', { schema: ticketQrSchema }) qr?: string,
  ) {
    return this.tickets.verify(ticketNo, qr);
  }

  @Post(':ticketNo/board')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Passenger boarded')
  board(
    @Param('ticketNo', { schema: ticketNoSchema }) ticketNo: string,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
    @Body({ schema: boardTicketSchema }) body?: { qr?: string },
  ) {
    return this.tickets.board(user, ticketNo, tenantId, body?.qr);
  }
}
