import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { RegistryAccessService } from '../common/registry-access.service.js';
import {
  attributeDefinitionListQuerySchema,
  createAttributeDefinitionSchema,
  type AttributeDefinitionListQuery,
  type CreateAttributeDefinitionDto,
} from '../dto/attribute-definition.dto.js';
import { AttributeDefinitionsService } from './attribute-definitions.service.js';

@Controller('attribute-definitions')
export class AttributeDefinitionsController {
  constructor(
    private readonly definitions: AttributeDefinitionsService,
    private readonly access: RegistryAccessService,
  ) {}

  @Get()
  @ResponseMessage('Attribute definitions retrieved successfully')
  list(
    @Query({ schema: attributeDefinitionListQuerySchema })
    query: AttributeDefinitionListQuery,
    @CurrentUser() user: AuthUser,
  ) {
    this.access.requireUser(user);
    return this.definitions.list(query);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Attribute definition created successfully')
  create(
    @Body({ schema: createAttributeDefinitionSchema })
    dto: CreateAttributeDefinitionDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.definitions.create(user, dto);
  }
}
