import { getSettings } from './db.mjs';
import {
  roundYer as sharedRoundYer,
  calculateSheinPricing as sharedCalculateSheinPricing,
  formatDualPrice as sharedFormatDualPrice,
  buildQuoteReplyAr as sharedBuildQuoteReplyAr,
  buildInvoiceTextAr as sharedBuildInvoiceTextAr,
  buildOrderStatusReplyAr as sharedBuildOrderStatusReplyAr,
  isValidConfirmedPrice,
} from '../shared/accounting.mjs';

export { isValidConfirmedPrice };

export function roundYer(amount, step = 100) {
  return sharedRoundYer(amount, step);
}

export function calculateSheinPricing({
  redPrice,
  originalPrice = 0,
  sourceCurrency = 'SAR',
  quantity = 1,
  settingsOverride = null,
}) {
  return sharedCalculateSheinPricing({
    redPrice,
    originalPrice,
    sourceCurrency,
    quantity,
    settings: settingsOverride || getSettings(),
  });
}

export function formatDualPrice(sar, yer, settingsOverride = null) {
  return sharedFormatDualPrice(sar, yer, settingsOverride || getSettings());
}

export function buildQuoteReplyAr({
  title,
  sku,
  size,
  color,
  pricing,
  sourceType = 'shein',
  supplierName = 'SHEIN',
  settingsOverride = null,
}) {
  return sharedBuildQuoteReplyAr({
    title,
    sku,
    size,
    color,
    pricing,
    sourceType,
    supplierName,
    settings: settingsOverride || getSettings(),
  });
}

export function buildInvoiceTextAr(summary, storeNameOrSettings = null) {
  const settings =
    typeof storeNameOrSettings === 'string'
      ? { ...getSettings(), store_name: storeNameOrSettings }
      : storeNameOrSettings || getSettings();
  return sharedBuildInvoiceTextAr(summary, settings);
}

export function buildOrderStatusReplyAr(summary, settingsOverride = null) {
  return sharedBuildOrderStatusReplyAr(summary, settingsOverride || getSettings());
}
