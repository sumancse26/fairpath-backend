import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { Public } from '../../../common/decorators/public.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import { TenantScope } from '../../catalog/common/tenant-scope.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { ticketNoSchema } from '../dto/booking.dto.js';
import { TicketsService } from './tickets.service.js';

@Controller('tickets')
export class TicketsController {
  constructor(private readonly tickets: TicketsService) {}

  /** Anyone holding a ticket (or a gate scanner) may check it; no traveler data is returned. */
  @Get(':ticketNo/verify')
  @Public()
  @ResponseMessage('Ticket verified')
  verify(@Param('ticketNo', { schema: ticketNoSchema }) ticketNo: string) {
    return this.tickets.verify(ticketNo);
  }

  @Post(':ticketNo/board')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Passenger boarded')
  board(
    @Param('ticketNo', { schema: ticketNoSchema }) ticketNo: string,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.tickets.board(user, ticketNo, tenantId);
  }
}
