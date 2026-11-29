import { z } from 'zod';
import { ALL_PERMISSION_CODES } from '../../permission/permissions.js';

const percent = z.number().int().min(0).max(100).nullable();
const amount = z.number().int().min(0).nullable();

export const roleDto = z.object({
  name: z.string().trim().min(1).max(60),
  permissions: z.array(z.enum(ALL_PERMISSION_CODES as [string, ...string[]])),
  itemDiscountPercent: percent,
  itemDiscountAmount: amount,
  orderDiscountPercent: percent,
  orderDiscountAmount: amount,
});
export const updateRoleDto = roleDto.partial().extend({ version: z.number().int().min(1) });

export type RoleDto = z.infer<typeof roleDto>;
