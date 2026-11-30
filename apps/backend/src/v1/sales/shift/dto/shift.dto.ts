import { z } from 'zod';

const money = z.number().int().min(0).max(9_999_999_999);
const at = z.iso.datetime({ offset: true });
// Every request of this chapter says who did it and whether it happened without a connection.
// Online, the employee must be the one whose PIN token the request carries. An offline record is
// uploaded later, perhaps by the next cashier, so there the body is the only place that knows.
const who = { employeeId: z.uuid(), offline: z.boolean().default(false) };
// A manager's go-ahead for something the employee may not do alone, as on a sale (chapter 5):
//   online:  authorisationId, from POST /pin/authorise; it is used up here
//   offline: approvedBy, the manager whose PIN the terminal itself checked
const approvals = (...permissions: [string, ...string[]]) =>
  z.array(z.object({ permission: z.enum(permissions), authorisationId: z.uuid().optional(), approvedBy: z.uuid().optional() })).max(1).default([]);

export const openShiftDto = z.object({ ...who, openedAt: at, openingFloat: money });
export const closeShiftDto = z.object({ ...who, closedAt: at, countedCash: money, note: z.string().trim().max(200).optional(), approvals: approvals('SHIFT_CLOSE') });
export const cashMovementDto = z
  .object({ ...who, at, type: z.enum(['in', 'out', 'drawer']), amount: money, reason: z.string().trim().min(1).max(200), approvals: approvals('OPEN_DRAWER') })
  .refine((m) => (m.type === 'drawer' ? m.amount === 0 : m.amount > 0), { path: ['amount'], message: 'in and out move an amount; opening the drawer moves none' });
export const listShiftsDto = z.object({
  terminalId: z.uuid().optional(),
  state: z.enum(['open', 'closed']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export type OpenShiftDto = z.infer<typeof openShiftDto>;
export type CloseShiftDto = z.infer<typeof closeShiftDto>;
export type CashMovementDto = z.infer<typeof cashMovementDto>;
