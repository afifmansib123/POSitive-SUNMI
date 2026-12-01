// The two kinds of document a till makes that a person looks up afterwards.
export const SALES_TABS = [
  { id: 'sales', href: '/sales', word: 'sInvoices' as const },
  { id: 'returns', href: '/sales/returns', word: 'sReturns' as const },
];
