import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtAuthProvider } from './jwt.provider.js';
import { PrismaRefreshTokenStore } from './refresh-token.store.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';

@Module({
  imports: [DatabaseModule],
  controllers: [AuthController],
  providers: [
    AuthService,
    JwtAuthProvider,
    JwtAuthGuard,
    PrismaRefreshTokenStore,
  ],
  exports: [AuthService],
})
export class AuthModule {}
