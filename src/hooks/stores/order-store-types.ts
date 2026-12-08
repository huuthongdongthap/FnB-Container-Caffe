/* ─── Canonical Customer-Safe DTO (mirrors worker/src/schemas/orders.ts) ───── */
export interface CustomerOrderItem {
  menuItemId?: string | null;
  name: string;
  quantity: number;
  unitPriceCents: number;
  subtotalCents: number;
  modifiers?: Array<{ name: string; priceAdjustment: number }>;
  notes?: string | null;
  status: OrderStatus;
  /** Menu item id from catalog — present for catalog reference items, absent when
     stripped by server projection. Reorder uses this to match back to the menu. */
  menuItemId?: string | null;
  /** Product id (legacy alias) — present for catalog reference items. */
  productId?: string | null;
}

export interface CustomerOrder {
  id: string;
  orderNumber: string;
  table?: { id: string; name: string } | null;
  items: CustomerOrderItem[];
  channel: OrderChannel;
  subtotal: number;
  discountAmount: number;
  taxAmount: number;
  totalAmount: number;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  paymentMethod?: string;
  estimatedMinutes?: number;
  notes?: string | null;
  createdAt: string;
  updatedAt: string;
}

/* ─── Legacy UI types (snake_case) — retained for write path compatibility ─── */
export interface OrderItem {
  id: string;
  name: string;
  price: number;
  quantity: number;
}

export interface Order {
  id: string;
  status: string;
  total: number;
  payment_status: string;
  payment_method: string;
  customer_name: string;
  customer_phone: string;
  customer_address?: string;
  items: OrderItem[];
  created_at: string;
  discount?: number;
  shipping_fee?: number;
  notes?: string;
  table_id?: string;
  order_type?: 'dine_in' | 'takeaway' | 'delivery';
  points_earned?: number;
  cashback_earned?: number;
}

export interface CreateOrderPayload {
  items: OrderItem[];
  total: number;
  customer_name: string;
  customer_phone: string;
  customer_email?: string;
  customer_address?: string;
  payment_method: string;
  notes?: string;
  delivery_time?: string;
  shipping_fee?: number;
  discount?: number;
  tip?: number;
  table_id?: string;
  order_type?: 'dine_in' | 'takeaway' | 'delivery';
}

/* ─── Enums from worker/src/schemas/common.ts ────────────────────────────── */
export type OrderStatus =
  | 'pending'
  | 'confirmed'
  | 'preparing'
  | 'ready'
  | 'delivering'
  | 'served'
  | 'delivered'
  | 'completed'
  | 'cancelled'
  | 'failed'
  | 'expired'
  | 'refunded';

export type PaymentStatus =
  | 'unpaid'
  | 'paid'
  | 'cod_pending'
  | 'pending'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'refunded'
  | 'partially_refunded';

export type OrderChannel = 'dine_in' | 'takeaway' | 'delivery';

/* ─── Store State ────────────────────────────────────────────────────────── */
export interface OrderState {
  currentOrder: CustomerOrder | null;
  orderHistory: CustomerOrder[];
  loading: boolean;
  error: string | null;
  pollingId: number | null;
  /** Guards against a second poller being stacked on top of the first. */
  isPolling: boolean;
  eventSource: EventSource | null;
  /** Cancels the in-flight poll fetch so its late response is discarded. */
  abortController: AbortController | null;
  /** Active order ID currently being observed by fetch/SSE/polling. */
  observedOrderId?: string | null;
  queuedOffline: boolean;
  /** Guards against a second flush stacking on the first; the queue is IndexedDB, so overlap would sync a record twice. */
  flushInProgress: boolean;

  createOrder: (payload: CreateOrderPayload, idempotencyKey?: string) => Promise<CustomerOrder | null>;
  fetchOrder: (id: string) => Promise<void>;
  startPolling: (id: string) => void;
  stopPolling: () => void;
  subscribeToOrder: (id: string) => void;
  unsubscribeFromOrder: () => void;
  flushQueuedOrders: () => Promise<CustomerOrder | null>;
}
