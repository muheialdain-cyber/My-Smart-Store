export type WhatsAppConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'reconnecting'
  | 'qr_ready'
  | 'pairing_code_ready'
  | 'connected'
  | 'needs_relink'
  | 'banned_temp'
  | 'outdated';

export interface WhatsAppStatus {
  provider: 'baileys' | 'cloud_api';
  status: WhatsAppConnectionState;
  statusLabelAr?: string;
  hasSession?: boolean;
  qrDataUrl: string;
  pairingCode?: string;
  phoneInfo: { id: string; name: string } | null;
  lastError: string;
  botMode: 'auto' | 'approve' | 'manual';
  lanUrls?: string[];
  engineReady?: boolean;
  engineName?: string;
}

export interface OrderItem {
  id: number;
  customer_id: number;
  batch_id: number | null;
  source_type: 'shein' | 'supplier';
  supplier_name: string;
  title: string;
  sku: string;
  product_url: string;
  image_url: string;
  size: string;
  color: string;
  quantity: number;
  original_price_sar: number;
  red_price_sar: number;
  commission_sar: number;
  shipping_sar: number;
  unit_cost_sar: number;
  unit_sell_sar: number;
  unit_sell_yer: number;
  total_sell_sar: number;
  total_sell_yer: number;
  exchange_rate_used?: number;
  status: 'quoted' | 'confirmed' | 'ordered' | 'shipping' | 'arrived' | 'sorted' | 'delivered' | 'cancelled';
  sorted_at: string | null;
  notes: string;
  created_at: string;
  customer_name?: string;
  customer_phone?: string;
  bag_number?: number;
  customer_city?: string;
  customer_totals?: CustomerTotals;
}

export interface Payment {
  id: number;
  customer_id: number;
  amount_sar: number;
  amount_yer: number;
  currency: 'SAR' | 'YER';
  original_amount?: number;
  exchange_rate_used?: number;
  method: string;
  note: string;
  created_at: string;
}

export interface CustomerTotals {
  confirmed_count: number;
  sorted_count: number;
  total_sar: number;
  total_yer: number;
  paid_sar: number;
  paid_yer: number;
  remaining_sar: number;
  remaining_yer: number;
  sar_to_yer_rate: number;
}

export interface Customer {
  id: number;
  phone: string;
  jid: string;
  name: string;
  bag_number: number | null;
  city: string;
  notes: string;
  ai_enabled: number;
  contact_type?: 'customer' | 'supplier' | 'other';
  classification_source?: 'auto' | 'manual';
  unread_count?: number;
  needs_human?: number;
  created_at: string;
  updated_at: string;
  last_message?: string;
  last_message_at?: string;
  draft_count?: number;
  deleted_count?: number;
  media_count?: number;
  total_messages?: number;
  items?: OrderItem[];
  payments?: Payment[];
  totals?: CustomerTotals;
}

export type MessageDeliveryStatus =
  | 'received'
  | 'pending'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed'
  | 'manual_pending'
  | 'draft'
  | 'rejected';

export interface ChatMessage {
  id: number;
  customer_id: number;
  direction: 'in' | 'out';
  body: string;
  media_url: string;
  media_type: string;
  media_name?: string;
  media_mime?: string;
  wa_msg_id?: string;
  wa_timestamp?: number;
  is_deleted_remote?: number;
  deleted_at?: string;
  is_edited?: number;
  original_body?: string;
  edit_history_json?: string;
  is_history?: number;
  ai_analysis_json: string;
  status: MessageDeliveryStatus;
  send_error?: string;
  is_ai: number;
  created_at: string;
  customer_name?: string;
  customer_phone?: string;
  bag_number?: number | null;
}

export interface ArchiveStats {
  chatsCount: number;
  typeCounts?: {
    all: number;
    customer: number;
    supplier: number;
    other: number;
  };
  totalMessages: number;
  mediaCount: number;
  deletedPreservedCount: number;
  editedCount: number;
  historyCount: number;
}

export interface CatalogItem {
  id: number;
  title: string;
  category: string;
  supplier_name: string;
  supplier_phone: string;
  sku: string;
  cost_sar: number;
  sell_sar: number;
  cost_yer: number;
  sell_yer: number;
  image_url: string;
  keywords: string;
  in_stock: number;
}

export interface Batch {
  id: number;
  name: string;
  source_type: 'shein' | 'supplier';
  supplier_name: string;
  status: 'collecting' | 'ordered' | 'shipping' | 'arrived' | 'completed';
  coupon_discount_sar: number;
  extra_shipping_sar: number;
  notes: string;
  created_at: string;
  items: OrderItem[];
  metrics: {
    pieces: number;
    sortedPieces: number;
    totalSellSar: number;
    totalSellYer: number;
    totalCostSar: number;
    totalShippingSar?: number;
    totalShippingCollectedSar?: number;
    netProfitSar: number;
    netProfitYer: number;
  };
}

export interface AuditLogEntry {
  id: number;
  entity_type: string;
  entity_id: number;
  action: string;
  from_value: string;
  to_value: string;
  note: string;
  created_at: string;
}

export interface FinancialReportsData {
  summary: {
    totalPieces: number;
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
  includeShippingInProfit: boolean;
  customerBalances: Array<{
    customer_id: number;
    bag_number: number | null;
    name: string;
    phone: string;
    pieces: number;
    total_sar: number;
    total_yer: number;
    paid_sar: number;
    paid_yer: number;
    remaining_sar: number;
    remaining_yer: number;
  }>;
  batchProfits: Array<{
    batch_id: number;
    name: string;
    status: string;
    created_at: string;
    pieces: number;
    total_sell_sar: number;
    total_sell_yer: number;
    total_cost_sar: number;
    shipping_collected_sar: number;
    coupon_discount_sar: number;
    extra_shipping_sar: number;
    net_profit_sar: number;
    net_profit_yer: number;
  }>;
  monthlyProfits: Array<{
    month: string;
    pieces: number;
    revenue_sar: number;
    revenue_yer: number;
    cost_sar: number;
    shipping_collected_sar: number;
    coupon_discount_sar: number;
    extra_shipping_sar: number;
    net_profit_sar: number;
    net_profit_yer: number;
  }>;
}

export interface SettingsMap {
  store_name: string;
  sar_to_yer_rate: string;
  usd_to_sar_rate: string;
  shein_commission_type: string;
  shein_commission_value: string;
  shein_shipping_per_item_sar: string;
  include_shipping_in_profit?: string;
  round_yer_to: string;
  default_display_currency: string;
  bot_mode: 'auto' | 'approve' | 'manual';
  whatsapp_provider: 'baileys' | 'cloud_api';
  whatsapp_cloud_token: string;
  whatsapp_cloud_phone_id: string;
  whatsapp_cloud_verify_token: string;
  gemini_api_key: string;
  gemini_model: string;
  bot_greeting: string;
}

export interface BackupTotalsSummary {
  confirmedOrdersCount: number;
  totalSellSar: number;
  totalSellYer: number;
  totalPaidSar: number;
  totalPaidYer: number;
  totalRemainingSar: number;
  totalRemainingYer: number;
}

export interface AutoBackupEntry {
  id: string;
  filename?: string;
  kind: 'daily' | 'pre_restore';
  exportedAt: string;
  counts: Record<string, number>;
  totals?: BackupTotalsSummary;
}

export interface DashboardData {
  whatsapp: WhatsAppStatus;
  settings: {
    store_name: string;
    sar_to_yer_rate: number;
    bot_mode: string;
    default_display_currency?: string;
    include_shipping_in_profit?: string;
    has_gemini_key: boolean;
  };
  stats: {
    customersCount: number;
    suppliersCount?: number;
    needsHumanCount?: number;
    totalPieces: number;
    pendingDrafts: number;
    quotedItems: number;
    awaitingSort: number;
    sortedItems: number;
    catalogCount: number;
    batchesCount: number;
    totalRevenueSar: number;
    totalRevenueYer: number;
    totalCostSar: number;
    totalShippingSar?: number;
    totalShippingCollectedSar?: number;
    totalShippingCollectedYer?: number;
    includeShippingInProfit?: boolean;
    totalProfitSar: number;
    totalProfitYer: number;
    totalPaidSar: number;
    totalPaidYer: number;
    totalRemainingSar: number;
    totalRemainingYer: number;
  };
  recentDrafts: ChatMessage[];
}
