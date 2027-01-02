/**
 * Opening stock: what a company already had when it started using Stocked.
 * It is recorded as a 'purchase' movement, marked by its reference — the Add
 * Item screen and item review write "Opening stock", sample data writes
 * "SAMPLE-OPENING". Nobody is owed for it, so it posts to Opening Balance
 * Equity (lib/journal-mapping) and never waits for an invoice or payment
 * (lib/receipt-settlements). Pure, so the journal mapping can use it anywhere.
 */
const OPENING_STOCK_REFS = new Set(['opening stock', 'sample-opening'])

export const isOpeningStock = (tx: { transaction_type?: string | null; reference_no?: string | null }) =>
  (tx.transaction_type == null || tx.transaction_type === 'purchase') &&
  OPENING_STOCK_REFS.has(String(tx.reference_no ?? '').trim().toLowerCase())
