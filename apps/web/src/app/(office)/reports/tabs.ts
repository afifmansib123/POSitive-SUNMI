// The reports, in the order a day is read: how it went, what sold, how it was paid, what is
// owed in VAT, what is owed to customers, what needs a manager, the tills, the shelf.
export const REPORT_TABS = [
  { id: 'overview', href: '/reports', word: 'rOverview' as const },
  { id: 'items', href: '/reports/items', word: 'rItems' as const },
  { id: 'payments', href: '/reports/payments', word: 'rPayments' as const },
  { id: 'vat', href: '/reports/vat', word: 'rVat' as const },
  { id: 'credit', href: '/reports/credit', word: 'rCredit' as const },
  { id: 'attention', href: '/reports/attention', word: 'rAttention' as const },
  { id: 'close', href: '/reports/close', word: 'rClose' as const },
  { id: 'stock', href: '/reports/stock', word: 'rStock' as const },
];
