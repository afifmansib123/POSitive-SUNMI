// The parts of purchasing: what was ordered, from whom, what to order next, what went back.
export const PURCHASING_TABS = [
  { id: 'orders', href: '/purchasing', word: 'pOrders' as const },
  { id: 'suppliers', href: '/purchasing/suppliers', word: 'pSuppliers' as const },
  { id: 'reorder', href: '/purchasing/reorder', word: 'pToOrder' as const },
  { id: 'returns', href: '/purchasing/returns', word: 'pReturns' as const },
];
