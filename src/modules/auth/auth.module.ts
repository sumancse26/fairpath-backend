import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { NavMenuController } from './nav-menu.controller.js';
import { NavMenuService } from './nav-menu.service.js';
import { JwtAuthProvider } from './jwt.provider.js';
import { PrismaRefreshTokenStore } from './refresh-token.store.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';

@Module({
  imports: [DatabaseModule],
  controllers: [AuthController, NavMenuController],
  providers: [
    AuthService,
    NavMenuService,
    JwtAuthProvider,
    JwtAuthGuard,
    PrismaRefreshTokenStore,
  ],
  exports: [AuthService],
})
export class AuthModule {}
