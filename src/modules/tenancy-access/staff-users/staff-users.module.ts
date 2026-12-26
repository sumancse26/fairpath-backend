import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../../database/database.module.js';
import { StaffUsersService } from './staff-users.service.js';
import { AuthModule } from '../../auth/auth.module.js';
import { StaffUsersController } from './staff-users.controller.js';

@Module({
  imports: [AuthModule, DatabaseModule],
  providers: [StaffUsersService],
  controllers: [StaffUsersController],
})
export class StaffUsersModule {}
