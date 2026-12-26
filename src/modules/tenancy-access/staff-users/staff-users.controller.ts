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
import {
  resetStaffPasswordSchema,
  setStaffStatusSchema,
  staffUserIdParamSchema,
  type ResetStaffPasswordSchema,
  type SetStaffStatusSchema,
} from '../dto/staff-user.dto.js';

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

  @Patch(':id/status')
  @ResponseMessage('Account status updated')
  async setStatus(
    @Param('id', { schema: staffUserIdParamSchema }) id: number,
    @Body({ schema: setStaffStatusSchema }) payload: SetStaffStatusSchema,
    @CurrentUser() user: AuthUser,
  ) {
    await this.staffUsersService.setStatus(id, payload.status, user);
  }

  @Post(':id/reset-password')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Password reset. The user has been signed out')
  async resetPassword(
    @Param('id', { schema: staffUserIdParamSchema }) id: number,
    @Body({ schema: resetStaffPasswordSchema })
    payload: ResetStaffPasswordSchema,
    @CurrentUser() user: AuthUser,
  ) {
    await this.staffUsersService.resetPassword(id, payload.password, user);
  }

  @Post(':id/reset-mfa')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Two-step verification reset')
  async resetMfa(
    @Param('id', { schema: staffUserIdParamSchema }) id: number,
    @CurrentUser() user: AuthUser,
  ) {
    await this.staffUsersService.resetMfa(id, user);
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
