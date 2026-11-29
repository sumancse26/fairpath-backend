import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../../database/database.module.js';
import { ApprovalRequestsService } from './approval-requests.service.js';
import { ApprovalRequestsController } from './approval-requests.controller.js';

@Module({
  imports: [DatabaseModule],
  providers: [ApprovalRequestsService],
  controllers: [ApprovalRequestsController],
})
export class ApprovalRequestsModule {}
