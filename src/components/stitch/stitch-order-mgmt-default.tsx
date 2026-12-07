/**
 * StitchOrderMgmtNew Default Data
 * Default configuration, navigation, stats, and sample order data.
 */
import { LayoutDashboard, Receipt, Package, Users } from 'lucide-react';
import type { NavItem, StatCardData, OrderData, FilterTab, OrderStatus, StatusBadgeConfig } from './StitchOrderMgmtNew-types';

/* ─── Glass Panel Class ──────────────────────────────────────────────── */

export const GLASS_CLASSES =
  'bg-white/5 backdrop-blur-[8px] border-[0.5px] border-white/10';

/* ─── Navigation Items ───────────────────────────────────────────────── */

export const DEFAULT_NAV_ITEMS: NavItem[] = [
  { label: 'Dashboard', key: 'dashboard', icon: <LayoutDashboard size={20} /> },
  { label: 'Orders', key: 'orders', icon: <Receipt size={20} />, active: true },
  { label: 'Inventory', key: 'inventory', icon: <Package size={20} /> },
  { label: 'Staffing', key: 'staffing', icon: <Users size={20} /> },
];

/* ─── Stats Data ─────────────────────────────────────────────────────── */

export const DEFAULT_STATS: StatCardData[] = [
  { label: 'Active Orders', value: '24', icon: 'activeOrders' },
  { label: 'In Preparation', value: '12', icon: 'inPreparation' },
  { label: 'Ready for Pickup', value: '06', icon: 'readyPickup' },
  { label: 'Avg. Lead Time', value: '8.5m', icon: 'avgLeadTime' },
];

/* ─── Sample Orders ──────────────────────────────────────────────────── */

export const DEFAULT_ORDERS: OrderData[] = [
  {
    id: '#AC-9821', customer: 'Julian Vane', table: 'Table B01',
    timeAgo: '2 mins ago', status: 'pending',
    items: [{ name: 'Midnight Espresso', quantity: 2 }, { name: 'Smoked Truffle Croissant', quantity: 1 }, { name: 'Hibiscus Cold Brew', quantity: 1 }],
    total: '$34.50',
  },
  {
    id: '#AC-9819', customer: 'Elena Thorne', table: 'Table A04',
    timeAgo: '8 mins ago', status: 'preparing',
    items: [{ name: 'Golden Matcha Latte', quantity: 1 }, { name: 'Lavender Scone', quantity: 1 }, { name: 'Avocado Sourdough', quantity: 1 }],
    total: '$28.20',
  },
  {
    id: '#AC-9818', customer: 'Marcus Chen', table: 'Bar Counter 02',
    timeAgo: '12 mins ago', status: 'ready',
    items: [{ name: 'Iced Nitro Cold Brew', quantity: 1 }, { name: 'Dark Chocolate Ganache Tart', quantity: 1 }],
    total: '$18.00',
  },
  {
    id: '#AC-9817', customer: 'Sara Loft', table: 'Table C09',
    timeAgo: '15 mins ago', status: 'served',
    items: [{ name: 'Double Espresso', quantity: 1 }, { name: 'Sparkling Water', quantity: 1 }, { name: 'Pistachio Macaron', quantity: 3 }],
    total: '$22.50',
  },
  {
    id: '#AC-9816', customer: 'David Miller', table: 'Table B05',
    timeAgo: '1 min ago', status: 'pending',
    items: [{ name: 'Smoked Salmon Toast', quantity: 1 }, { name: 'Earl Grey Tea', quantity: 1 }, { name: 'Mineral Water', quantity: 1 }],
    total: '$31.00',
  },
  {
    id: '#AC-9815', customer: 'Guest User', table: '',
    timeAgo: '', status: 'cancelled',
    items: [],
    total: '$45.00',
    cancelledReason: 'Payment Failed',
  },
];

/* ─── Filter Tabs ────────────────────────────────────────────────────── */

export const FILTER_TABS: FilterTab[] = [
  { key: 'all', tKey: 'orderMgmt.all' },
  { key: 'pending', tKey: 'orderMgmt.pending' },
  { key: 'confirmed', tKey: 'orderMgmt.confirmed' },
  { key: 'preparing', tKey: 'orderMgmt.preparing' },
  { key: 'ready', tKey: 'orderMgmt.ready' },
  { key: 'delivering', tKey: 'orderMgmt.delivering' },
  { key: 'served', tKey: 'orderMgmt.served' },
  { key: 'delivered', tKey: 'orderMgmt.delivered' },
  { key: 'completed', tKey: 'orderMgmt.completed' },
  { key: 'cancelled', tKey: 'orderMgmt.cancelled' },
  { key: 'failed', tKey: 'orderMgmt.failed' },
  { key: 'expired', tKey: 'orderMgmt.expired' },
];

/* ─── Status Badge Styles (Design DNA — canonical palette) ────────── */

export const STATUS_BADGE_CONFIG: Record<OrderStatus, StatusBadgeConfig> = {
  pending: {
    bg: 'bg-[var(--aura-tertiary,#efbd8a)]/15',
    text: 'text-[var(--aura-tertiary,#efbd8a)]',
    border: 'border-[var(--aura-tertiary,#efbd8a)]/40',
    tKey: 'orderMgmt.pending',
  },
  confirmed: {
    bg: 'bg-[var(--aura-primary,#b8c7e2)]/15',
    text: 'text-[var(--aura-primary,#b8c7e2)]',
    border: 'border-[var(--aura-primary,#b8c7e2)]/40',
    tKey: 'orderMgmt.confirmed',
  },
  preparing: {
    bg: 'bg-[var(--aura-primary,#b8c7e2)]/15',
    text: 'text-[var(--aura-primary,#b8c7e2)]',
    border: 'border-[var(--aura-primary,#b8c7e2)]/40',
    tKey: 'orderMgmt.preparing',
  },
  ready: {
    bg: 'bg-[var(--aura-primary,#b8c7e2)]/15',
    text: 'text-[var(--aura-primary,#b8c7e2)]',
    border: 'border-[var(--aura-primary,#b8c7e2)]/40',
    tKey: 'orderMgmt.ready',
  },
  delivering: {
    bg: 'bg-[var(--aura-primary,#b8c7e2)]/15',
    text: 'text-[var(--aura-primary,#b8c7e2)]',
    border: 'border-[var(--aura-primary,#b8c7e2)]/40',
    tKey: 'orderMgmt.delivering',
  },
  served: {
    bg: 'bg-[var(--aura-secondary,#c6c6c7)]/15',
    text: 'text-[var(--aura-secondary,#c6c6c7)]',
    border: 'border-[var(--aura-secondary,#c6c6c7)]/30',
    tKey: 'orderMgmt.served',
  },
  delivered: {
    bg: 'bg-[var(--aura-secondary,#c6c6c7)]/15',
    text: 'text-[var(--aura-secondary,#c6c6c7)]',
    border: 'border-[var(--aura-secondary,#c6c6c7)]/40',
    tKey: 'orderMgmt.delivered',
  },
  completed: {
    bg: 'bg-[var(--aura-secondary,#c6c6c7)]/20',
    text: 'text-[var(--aura-secondary,#c6c6c7)]',
    border: 'border-[var(--aura-secondary,#c6c6c7)]/30',
    tKey: 'orderMgmt.completed',
  },
  cancelled: {
    bg: 'bg-[var(--aura-error,#ffb4ab)]/15',
    text: 'text-[var(--aura-error,#ffb4ab)]',
    border: 'border-[var(--aura-error,#ffb4ab)]/40',
    tKey: 'orderMgmt.cancelled',
  },
  failed: {
    bg: 'bg-[var(--aura-error,#ffb4ab)]/15',
    text: 'text-[var(--aura-error,#ffb4ab)]',
    border: 'border-[var(--aura-error,#ffb4ab)]/40',
    tKey: 'orderMgmt.failed',
  },
  expired: {
    bg: 'bg-[var(--aura-outline-variant,#44474d)]/15',
    text: 'text-[var(--aura-outline-variant,#44474d)]',
    border: 'border-[var(--aura-outline-variant,#44474d)]/30',
    tKey: 'orderMgmt.expired',
  },
};

export const STATUS_BAR_CLASSES: Record<OrderStatus, string> = {
  pending: 'bg-[var(--aura-tertiary,#efbd8a)] shadow-[0_0_10px_rgba(239,189,138,0.5)]',
  confirmed: 'bg-[var(--aura-primary,#b8c7e2)] shadow-[0_0_10px_rgba(184,199,226,0.5)]',
  preparing: 'bg-[var(--aura-primary,#b8c7e2)] shadow-[0_0_10px_rgba(184,199,226,0.5)]',
  ready: 'bg-[var(--aura-primary,#b8c7e2)] shadow-[0_0_10px_rgba(184,199,226,0.5)]',
  delivering: 'bg-[var(--aura-primary,#b8c7e2)] shadow-[0_0_10px_rgba(184,199,226,0.5)]',
  served: 'bg-[var(--aura-secondary,#c6c6c7)] shadow-[0_0_10px_rgba(198,198,199,0.4)]',
  delivered: 'bg-[var(--aura-secondary,#c6c6c7)] shadow-[0_0_10px_rgba(198,198,199,0.4)]',
  completed: 'bg-[var(--aura-secondary,#c6c6c7)] shadow-[0_0_10px_rgba(198,198,199,0.4)]',
  cancelled: 'bg-[var(--aura-error,#ffb4ab)] shadow-[0_0_10px_rgba(255,180,171,0.5)]',
  failed: 'bg-[var(--aura-error,#ffb4ab)] shadow-[0_0_10px_rgba(255,180,171,0.5)]',
  expired: 'bg-[var(--aura-outline-variant,#44474d)] shadow-[0_0_10px_rgba(68,71,77,0.4)]',
};

/* ─── Status Helpers ─────────────────────────────────────────────────── */

/** Returns the action label key for advancing an order to the next status. */
export function getActionForStatus(status: OrderStatus, orderType?: string): string {
  switch (status) {
    case 'pending': return 'preparing';
    case 'confirmed': return 'preparing';
    case 'preparing': return 'ready';
    case 'ready': return orderType === 'delivery' ? 'delivering' : 'serve';
    case 'delivering': return 'deliver';
    case 'served':
    case 'delivered': return 'complete';
    default: return 'completed';
  }
}
