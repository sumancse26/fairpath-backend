import { Controller, Get, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../common/decorators/response-message.decorator.js';
import { NavMenuService } from './nav-menu.service.js';
import type { AuthUser } from './types/auth.types.js';

@Controller('auth/nav-menus')
@UseGuards(JwtAuthGuard)
export class NavMenuController {
  constructor(private readonly navMenuService: NavMenuService) {}

  @Get()
  @ResponseMessage('Navigation menu retrieved')
  list(@CurrentUser() user: AuthUser) {
    return this.navMenuService.listForUser(user);
  }
}
