import { z } from 'zod';

const pin = z.string().regex(/^\d{4}$/, 'PIN is 4 digits');

const password = z.string().min(8).max(100);
// A back-office login. Its phone or e-mail is fixed once given; its password can be set again.
const login = z
  .object({
    phone: z.string().regex(/^01[3-9]\d{8}$/).optional(),
    email: z.email().optional(),
    password,
  })
  .refine((v) => v.phone || v.email, { message: 'phone or email is required' });

export const createEmployeeDto = z.object({
  name: z.string().trim().min(1).max(120),
  pin,
  roleIds: z.array(z.uuid()).min(1),
  login: login.optional(),
});

export const updateEmployeeDto = z.object({
  version: z.number().int().min(1),
  name: z.string().trim().min(1).max(120).optional(),
  pin: pin.optional(),
  roleIds: z.array(z.uuid()).min(1).optional(),
  status: z.enum(['enabled', 'disabled']).optional(),
  // for an employee who has no login yet (EMPLOYEE_HAS_LOGIN otherwise)
  login: login.optional(),
  // a new password for the login the employee has (EMPLOYEE_NO_LOGIN otherwise)
  password: password.optional(),
});

export type CreateEmployeeDto = z.infer<typeof createEmployeeDto>;
export type UpdateEmployeeDto = z.infer<typeof updateEmployeeDto>;
