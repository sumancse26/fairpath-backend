import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Cookie } from '../../../common/decorators/cookie.decorator.js';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import {
  createRoleSchema,
  createStaffUserSchema,
  roleIdParamSchema,
  roleListQuerySchema,
  staffUserListQuerySchema,
  updateRoleSchema,
  type CreateRoleSchema,
  type CreateStaffUserSchema,
  type RoleListQuerySchema,
  type StaffUserListQuerySchema,
  type UpdateRoleSchema,
} from '../dto/staff-user.dto.js';
import { StaffUsersService } from './staff-users.service.js';

@Controller('staff-users')
export class StaffUsersController {
  constructor(private readonly staffUsersService: StaffUsersService) {}

  @Get()
  @ResponseMessage('Staff users retrieved successfully')
  async getStaffUsers(
    @Query({ schema: staffUserListQuerySchema })
    query: StaffUserListQuerySchema,
    @CurrentUser() user: AuthUser,
  ) {
    return this.staffUsersService.getStaffUsers(query, user);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Staff user created successfully')
  async createStaffUser(
    @Body({ schema: createStaffUserSchema }) payload: CreateStaffUserSchema,
    @CurrentUser() user: AuthUser,
    @Cookie('tenant_id') cookieTenantId?: string,
  ) {
    return this.staffUsersService.createStaffUser(
      payload,
      user,
      cookieTenantId,
    );
  }

  @Get('roles')
  @ResponseMessage('Roles retrieved successfully')
  async getRoles(
    @Query({ schema: roleListQuerySchema }) query: RoleListQuerySchema,
    @CurrentUser() user: AuthUser,
  ) {
    return this.staffUsersService.getRoles(query, user);
  }

  @Get('roles/:id')
  @ResponseMessage('Role retrieved successfully')
  async getRole(
    @Param('id', { schema: roleIdParamSchema }) id: number,
    @CurrentUser() user: AuthUser,
  ) {
    return this.staffUsersService.getRole(id, user);
  }

  @Post('roles')
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Role created successfully')
  async createRole(
    @Body({ schema: createRoleSchema }) payload: CreateRoleSchema,
    @CurrentUser() user: AuthUser,
  ) {
    return this.staffUsersService.createRole(payload, user);
  }

  @Patch('roles/:id')
  @ResponseMessage('Role updated successfully')
  async updateRole(
    @Param('id', { schema: roleIdParamSchema }) id: number,
    @Body({ schema: updateRoleSchema }) payload: UpdateRoleSchema,
    @CurrentUser() user: AuthUser,
  ) {
    return this.staffUsersService.updateRole(id, payload, user);
  }

  @Delete('roles/:id')
  @ResponseMessage('Role deleted successfully')
  async deleteRole(
    @Param('id', { schema: roleIdParamSchema }) id: number,
    @CurrentUser() user: AuthUser,
  ) {
    return this.staffUsersService.deleteRole(id, user);
  }
}
