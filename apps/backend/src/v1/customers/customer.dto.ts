import { normalisePhone } from '@positive/documents';
import { z } from 'zod';

const text = (max: number) => z.string().trim().min(1).max(max);
// A phone number arrives however it was typed and leaves as eleven digits (LOC-07).
const phone = z.string().max(24).transform((typed, ctx) => {
  const digits = normalisePhone(typed);
  if (!digits) {
    ctx.addIssue({ code: 'custom', message: 'A Bangladesh mobile number, for example 01712345678' });
    return z.NEVER;
  }
  return digits;
});

const customerFields = { name: text(120), phone, note: text(300).nullish() };
export const customerDto = z.object(customerFields);
export const updateCustomerDto = z.object(customerFields).partial().extend({ version: z.number().int().min(1) });

const paging = { page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(20) };
export const listCustomersDto = z.object({
  q: z.string().trim().max(60).optional(), // part of a name, part of a phone number, or the code on a card
  credit: z.enum(['true']).optional(), // only customers who hold store credit
  ...paging,
});
export const pageDto = z.object(paging);

// A manager puts a balance right by hand (WS-081): + gives credit, - takes it away.
export const adjustCreditDto = z.object({
  amount: z.number().int().min(-9_999_999_999).max(9_999_999_999).refine((a) => a !== 0, { message: 'an adjustment of nothing' }),
  reason: text(200),
});

// Customers a shop already had before it had this system. The phone is checked row by row,
// so one bad row does not refuse the file: it is reported and the rest goes in.
export const importCustomersDto = z.object({
  rows: z.array(z.object({ name: z.string().trim().max(120), phone: z.string().trim().max(24), note: z.string().trim().max(300).nullish() })).min(1).max(2000),
});

export type CustomerDto = z.infer<typeof customerDto>;
export type UpdateCustomerDto = z.infer<typeof updateCustomerDto>;
export type ListCustomersDto = z.infer<typeof listCustomersDto>;
export type AdjustCreditDto = z.infer<typeof adjustCreditDto>;
export type ImportCustomersDto = z.infer<typeof importCustomersDto>;
