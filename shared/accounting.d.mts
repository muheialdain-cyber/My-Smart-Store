export const ORDER_STAGE_ORDER: readonly string[];
export const ORDER_STATUS_LABELS: Record<string, string>;

export function roundYer(amount: number, step?: number): number;
export function isShippingIncludedInProfit(settings?: Record<string, any>): boolean;

export function calculateSheinPricing(params: {
  redPrice: number;
  originalPrice?: number;
  sourceCurrency?: 'SAR' | 'USD' | 'YER' | string;
  quantity?: number;
  settings?: Record<string, any>;
}): {
  original_price_sar: number;
  red_price_sar: number;
  commission_sar: number;
  shipping_sar: number;
  unit_cost_sar: number;
  unit_sell_sar: number;
  unit_sell_yer: number;
  total_sell_sar: number;
  total_sell_yer: number;
  total_cost_sar: number;
  net_profit_sar: number;
  net_profit_yer: number;
  sar_to_yer_rate: number;
  exchange_rate_used: number;
  quantity: number;
};

export function normalizePaymentAmounts(params: {
  amount: number;
  currency?: 'SAR' | 'YER' | string;
  rate?: number;
}): {
  currency: 'SAR' | 'YER';
  original_amount: number;
  exchange_rate_used: number;
  amount_sar: number;
  amount_yer: number;
};

export function computeItemProfitSar(item: any, settings?: Record<string, any>): number;
export function computeItemShippingSar(item: any): number;
export function computeCustomerTotals(items?: any[], payments?: any[], settings?: Record<string, any>): {
  confirmed_count: number;
  sorted_count: number;
  total_sar: number;
  total_yer: number;
  paid_sar: number;
  paid_yer: number;
  remaining_sar: number;
  remaining_yer: number;
  sar_to_yer_rate: number;
};
export function computeBatchMetrics(batch: any, allItems?: any[], settings?: Record<string, any>): {
  pieces: number;
  sortedPieces: number;
  totalSellSar: number;
  totalSellYer: number;
  totalCostSar: number;
  totalShippingCollectedSar: number;
  netProfitSar: number;
  netProfitYer: number;
};
export function computeDashboardFinancials(
  items?: any[],
  payments?: any[],
  batches?: any[],
  settings?: Record<string, any>
): {
  totalPieces: number;
  pendingSortCount: number;
  totalRevenueSar: number;
  totalRevenueYer: number;
  totalCostSar: number;
  totalShippingCollectedSar: number;
  totalShippingCollectedYer: number;
  totalProfitSar: number;
  totalProfitYer: number;
  totalPaidSar: number;
  totalPaidYer: number;
  totalRemainingSar: number;
  totalRemainingYer: number;
  includeShippingInProfit: boolean;
};

export function formatDualPrice(sar: number, yer: number, settings?: Record<string, any>): string;
export function isValidConfirmedPrice(unitSellSar: number, unitSellYer: number): boolean;
export function buildQuoteReplyAr(params: {
  title?: string;
  sku?: string;
  size?: string;
  color?: string;
  pricing?: any;
  sourceType?: string;
  supplierName?: string;
  settings?: Record<string, any>;
}): string;
export function buildInvoiceTextAr(summary: any, settings?: Record<string, any> | string): string;
export function buildOrderStatusReplyAr(summary: any, settings?: Record<string, any>): string;
export function buildFinancialReports(params: {
  customers?: any[];
  batches?: any[];
  items?: any[];
  payments?: any[];
  settings?: Record<string, any>;
}): {
  summary: any;
  includeShippingInProfit: boolean;
  customerBalances: any[];
  batchProfits: any[];
  monthlyProfits: any[];
};
