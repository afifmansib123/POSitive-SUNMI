import { z } from 'zod';

// One row of the shop's own product list, as text: exactly what stood in the cells of the
// spreadsheet, under the names the back office matched its columns to. Nothing is converted on
// the way here: an amount arrives as "450.00" and is read by the service, so a row that cannot
// be read is answered with its reason instead of refusing the whole file.
const cell = z.string().max(400).nullish();
export const importRowDto = z.object({
  row: z.number().int().min(1).max(10_000_000), // its number in the file, to name it in the answer
  name: cell, nameBn: cell, category: cell, unit: cell, soldBy: cell, variant: cell,
  price: cell, cost: cell,
  barcodes: cell, // one or several codes, separated by spaces, commas or semicolons
  packBarcode: cell, packQuantity: cell, packPrice: cell,
  brand: cell, supplierItemCode: cell, shortCode: cell, status: cell,
});
// A whole file can be checked in one request (so two rows far apart that are the same product
// are seen); the import itself is sent in parts by the back office.
export const importDto = z.object({ rows: z.array(importRowDto).min(1).max(50_000) });

export type ImportRow = z.infer<typeof importRowDto>;
export type ImportField = Exclude<keyof ImportRow, 'row'>;
