import { z } from 'zod';

export const loginSchema = z.object({
  email: z
    .string()
    .trim()
    .min(1, 'Email is required')
    .max(100, 'Email is too long')
    .email('Invalid email address'),
  // Upper bound keeps oversized inputs away from the bcrypt hashing work.
  password: z
    .string()
    .min(1, 'Password is required')
    .max(128, 'Password is too long'),
  // Asked for only when the account has two-step verification.
  code: z.string().trim().max(10).optional(),
});

export type LoginDto = z.infer<typeof loginSchema>;
