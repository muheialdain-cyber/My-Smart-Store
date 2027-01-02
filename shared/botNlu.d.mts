export function normalizeArabicText(s?: string): string;
export const GENERIC_AND_CATEGORY_STOPWORDS: Set<string>;
export function extractAttributesLocal(text?: string): { size: string; color: string; quantity: number };
export function extractMeaningfulTokens(text?: string): string[];
export function matchCatalogSmart(
  text?: string,
  catalogItems?: any[]
): {
  bestMatch: any | null;
  candidates: any[];
  ambiguous: boolean;
  reason: string;
};
export function parseNumberedOptionChoice(text?: string, maxOptions?: number): number | null;
export function detectCustomerIntent(
  text?: string,
  context?: { pendingOptions?: any[]; hasQuotedItem?: boolean }
): {
  intent:
    | 'needs_human'
    | 'reject_order'
    | 'select_option'
    | 'check_balance'
    | 'order_status'
    | 'confirm_order'
    | 'ambiguous_confirm'
    | 'price_inquiry'
    | 'general_chat';
  attrs: { size: string; color: string; quantity: number };
  optionIndex: number | null;
  negated: boolean;
};
export function buildNumberedOptionsReplyAr(
  candidates: any[],
  settings?: Record<string, any>,
  formatDualPriceFn?: (sar: number, yer: number, settings?: Record<string, any>) => string
): string;
export function buildHumanHandoffReplyAr(settings?: Record<string, any>): string;
export function buildRejectionReplyAr(settings?: Record<string, any>): string;
export function buildAmbiguousConfirmReplyAr(quotedItem?: any, settings?: Record<string, any>): string;
