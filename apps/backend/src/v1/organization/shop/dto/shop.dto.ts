import { z } from 'zod';

const fields = {
  code: z.string().regex(/^[A-Z0-9]{2,8}$/, '2 to 8 capital letters or digits, e.g. DH01'),
  name: z.string().trim().min(1).max(120),
  // null takes a detail away again: a shop that printed a wrong BIN must be able to remove it
  nameBn: z.string().trim().min(1).max(120).nullish(),
  address: z.string().trim().min(1).max(300).nullish(),
  phone: z.string().trim().min(1).max(20).nullish(),
  bin: z.string().regex(/^\d{13}$/, 'BIN is 13 digits').nullish(),
};

export const createShopDto = z.object(fields);
// The code is printed in invoice numbers, so it cannot change after creation.
export const updateShopDto = z.object({ ...fields, version: z.number().int().min(1) }).omit({ code: true }).partial({ name: true });

export type CreateShopDto = z.infer<typeof createShopDto>;
export type UpdateShopDto = z.infer<typeof updateShopDto>;
