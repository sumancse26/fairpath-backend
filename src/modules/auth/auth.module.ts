import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { AccountSecurityController } from './account-security.controller.js';
import { AccountSecurityService } from './account-security.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { NavMenuController } from './nav-menu.controller.js';
import { NavMenuService } from './nav-menu.service.js';
import { JwtAuthProvider } from './jwt.provider.js';
import { PrismaRefreshTokenStore } from './refresh-token.store.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';

@Module({
  imports: [DatabaseModule],
  controllers: [AuthController, AccountSecurityController, NavMenuController],
  providers: [
    AccountSecurityService,
    AuthService,
    NavMenuService,
    JwtAuthProvider,
    JwtAuthGuard,
    PrismaRefreshTokenStore,
  ],
  exports: [AuthService],
})
export class AuthModule {}
