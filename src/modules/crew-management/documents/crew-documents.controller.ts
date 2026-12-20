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
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { TenantScope } from '../../catalog/common/tenant-scope.decorator.js';
import {
  createDocumentSchema,
  documentListQuerySchema,
  idPathSchema,
  type CreateDocumentDto,
  type DocumentListQuery,
} from '../dto/crew.dto.js';
import { CrewDocumentsService } from './crew-documents.service.js';

@Controller('crew-members/:id/documents')
export class CrewDocumentsController {
  constructor(private readonly documents: CrewDocumentsService) {}

  @Get()
  @ResponseMessage('Crew documents retrieved successfully')
  list(
    @Param('id', { schema: idPathSchema }) id: number,
    @Query({ schema: documentListQuerySchema }) query: DocumentListQuery,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.documents.list(user, id, query, tenantId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Crew document recorded successfully')
  create(
    @Param('id', { schema: idPathSchema }) id: number,
    @Body({ schema: createDocumentSchema }) dto: CreateDocumentDto,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.documents.create(user, id, dto, tenantId);
  }
}
