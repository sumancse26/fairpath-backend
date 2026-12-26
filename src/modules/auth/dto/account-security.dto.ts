import { z } from 'zod';
import { staffPasswordSchema } from './password.js';

const password = z.string().min(1, 'Password is required').max(128);
const code = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'Enter the 6-digit code');

export const changePasswordSchema = z.object({
  current_password: password,
  new_password: staffPasswordSchema,
});
export const setupMfaSchema = z.object({ password });
export const confirmMfaSchema = z.object({ code });
export const disableMfaSchema = z.object({ password, code });

export type ChangePasswordDto = z.infer<typeof changePasswordSchema>;
export type SetupMfaDto = z.infer<typeof setupMfaSchema>;
export type ConfirmMfaDto = z.infer<typeof confirmMfaSchema>;
export type DisableMfaDto = z.infer<typeof disableMfaSchema>;
