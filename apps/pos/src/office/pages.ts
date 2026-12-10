/** The permission each back-office page needs (a manager sees the pages their role allows). */
export const PAGE_PERM: Record<string, string[]> = {
  dashboard: ['sales.view_totals'], munshi: ['sales.view_totals'], invoices: ['sales.view_all', 'sales.view_totals'], customers: ['customers.view'],
  whatsapp: ['udhaar.reminders'], shifts: ['cash.view'], products: ['stock.view', 'product.manage'], expiry: ['reports.expiry', 'stock.view'],
  counts: ['stock.count'], movements: ['stock.view'], suppliers: ['suppliers.view'], purchases: ['purchases.receive'], expenses: ['expenses.view'],
  accounts: ['accounting.view'], reports: ['reports.sales'], approvals: ['approvals.decide'], team: ['staff.manage'], settings: ['settings.manage'],
};
