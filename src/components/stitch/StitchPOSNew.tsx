/**
 * StitchPOSNew — AURA CAFE POS Terminal (Warm Bronze Edition)
 *
 * Two-panel layout: left menu grid with search + category chips + add-ons,
 * right cart sidebar with quantity controls, subtotal/tax/total, pay buttons.
 * Warm bronze/amber glassmorphism palette.
 * Source: Stitch AI aura_cafe_pos_terminal export.
 *
 * States: loading, error, empty, populated
 */
'use client';

import { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, AlertCircle } from 'lucide-react';

import type { StitchPOSNewProps, POSNewCartItem } from './StitchPOSNew-types';
import { DEFAULT_MENU_ITEMS, DEFAULT_ADDONS, MENU_CATEGORIES } from './StitchPOSNew-types';
import type { POSCustomer as _POSCustomer } from '@/hooks/use-pos-customer';
import { POSHeader } from './StitchPOSNew-header';
import { MenuSection } from './StitchPOSNew-menu-section';
import { CartSidebar } from './StitchPOSNew-cart-sidebar';
import { POSFooter } from './StitchPOSNew-footer';
import { POS_STYLES } from './StitchPOSNew-styles';

export function StitchPOSNew({
  menuItems = DEFAULT_MENU_ITEMS,
  addOns = DEFAULT_ADDONS,
  categoryLabels,
  tables = [],
  selectedTableId,
  onSelectTable,
  orderType,
  onOrderTypeChange,
  deliveryAddress,
  onDeliveryAddressChange,
  deliveryRecipientName,
  onDeliveryRecipientNameChange,
  deliveryRecipientPhone,
  onDeliveryRecipientPhoneChange,
  cashTendered,
  onCashTenderedChange,
  tableLabel,
  guestLabel,
  orderNumber,
  loading = false,
  error = null,
  brandName = 'AURA CAFE',
  taxRate = 0,
  discount = 0,
  paymentMethod: externalPaymentMethod,
  staffName,
  staffRole,
  activeShift,
  onShiftAction,
  onNavigate,
  onCompleteOrder,
  onPayment,
  customer = null,
  onCustomerFound,
  onClearCustomer,
  useCashback = false,
  onToggleCashback,
  onOpenSchedule,
  onOpenDrawer,
  onPrintReceipt,
  onEndShift,
  cartResetKey = 0,
  isCompleting = false,
  deliveryErrors,
  firstInvalidField,
  invalidFocusSeq,
}: Readonly<StitchPOSNewProps>) {
  const { t } = useTranslation();
  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState('All');
  const [cart, setCart] = useState<POSNewCartItem[]>([]);
  const [cartOpen, setCartOpen] = useState(true);
  const [internalPaymentMethod, setInternalPaymentMethod] = useState<'payos' | 'cod'>('payos');
  const completingRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const checkoutBusy = isCompleting || submitting;
  const activePaymentMethod = externalPaymentMethod ?? internalPaymentMethod;

  useEffect(() => {
    if (cartResetKey > 0) {
      setCart([]);
    }
  }, [cartResetKey]);

  const categories = Array.from(
    new Set([
      ...MENU_CATEGORIES,
      ...menuItems.map((i) => i.category?.trim()).filter((c): c is string => Boolean(c)),
    ])
  );

  const hasCategoryMatch =
    activeCategory === 'All' ||
    menuItems.some(
      (item) => item.category?.toLowerCase() === activeCategory.toLowerCase()
    );

  const filteredItems = menuItems.filter((item) => {
    const matchesCategory =
      activeCategory === 'All' ||
      !hasCategoryMatch ||
      item.category?.toLowerCase() === activeCategory.toLowerCase();
    const matchesSearch = item.name
      .toLowerCase()
      .includes(searchQuery.toLowerCase());
    return matchesCategory && matchesSearch;
  });

  const getQuantity = (id: string) =>
    cart.find((c) => c.id === id)?.quantity ?? 0;

  const addToCart = (item: { id: string; name: string; price: number; category?: string }) => {
    if (isCompleting || completingRef.current) return;
    setCart((prev) => {
      const existing = prev.find((c) => c.id === item.id);
      if (existing) {
        return prev.map((c) =>
          c.id === item.id ? { ...c, quantity: c.quantity + 1 } : c
        );
      }
      return [
        ...prev,
        { id: item.id, name: item.name, price: item.price, quantity: 1 },
      ];
    });
  };

  const removeFromCart = (id: string) => {
    if (isCompleting || completingRef.current) return;
    setCart((prev) => {
      const existing = prev.find((c) => c.id === id);
      if (existing && existing.quantity <= 1) {
        return prev.filter((c) => c.id !== id);
      }
      return prev.map((c) =>
        c.id === id ? { ...c, quantity: c.quantity - 1 } : c
      );
    });
  };

  const subtotal = cart.reduce((acc, c) => acc + c.price * c.quantity, 0);
  const discountedSubtotal = Math.max(0, subtotal - discount);
  const tax = discountedSubtotal * taxRate;
  const total = discountedSubtotal + tax;
  const cartItemCount = cart.reduce((a, c) => a + c.quantity, 0);

  const handlePaymentSelect = (method: 'payos' | 'cod') => {
    setInternalPaymentMethod(method);
    onPayment?.(method);
  };

  const handleCompleteOrder = async (completedCart: POSNewCartItem[], completedTotal: number) => {
    if (isCompleting || completingRef.current) return;
    completingRef.current = true;
    setSubmitting(true);
    try {
      const result = await onCompleteOrder?.(completedCart, completedTotal, selectedTableId);
      if (result !== false) {
        setCart([]);
      }
    } catch {
      // Keep cart items if order completion fails
    } finally {
      completingRef.current = false;
      setSubmitting(false);
    }
  };

  /* ─── Loading State ─────────────────────────────────────────────── */
  if (loading) {
    return (
      <div
        className="min-h-screen flex items-center justify-center"
        style={{ backgroundColor: 'var(--aura-bg-page)' }}
      >
        <div className="flex flex-col items-center gap-4">
          <Loader2 className="w-10 h-10 animate-spin text-[var(--aura-tertiary)]" />
          <p className="text-[13px] text-[var(--aura-on-surface-variant)] tracking-widest uppercase font-body">
            {t('posNew.loadingText')}
          </p>
        </div>
      </div>
    );
  }

  /* ─── Error State ───────────────────────────────────────────────── */
  if (error) {
    return (
      <div
        className="min-h-screen flex items-center justify-center"
        style={{ backgroundColor: 'var(--aura-bg-page)' }}
      >
        <div className="glass-card p-10 flex flex-col items-center gap-4 max-w-md text-center">
          <AlertCircle className="w-10 h-10 text-[var(--aura-error)]" />
          <p className="text-[14px] text-[var(--aura-error)] font-body">{error}</p>
          <button
            type="button"
            className="px-6 py-3 bg-[var(--aura-tertiary-container)] text-[var(--aura-on-tertiary)] text-[11px] font-semibold uppercase tracking-wider rounded-lg hover:brightness-110 transition-all font-body border border-[rgba(239,189,138,0.5)]"
            onClick={() => window.location.reload()}
            aria-label={t('posNew.reboot')}
          >
            {t('posNew.reboot')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="min-h-screen flex flex-col select-none print:hidden no-print"
      style={{ backgroundColor: 'var(--aura-bg-page)', color: 'var(--aura-on-surface)', overflow: 'hidden', height: '100vh' }}
    >
      <POSHeader
        brandName={brandName}
        staffName={staffName}
        staffRole={staffRole}
        activeShift={activeShift}
        onShiftAction={onShiftAction}
        onOpenSchedule={onOpenSchedule}
        onNavigate={onNavigate}
      />

      {/* Clamp the scrollable menu pane cleanly between the fixed h-16 header and h-14 footer */}
      <main className="pt-16 pb-14 flex h-screen w-full relative overflow-hidden">
        <MenuSection
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          activeCategory={activeCategory}
          onCategoryChange={setActiveCategory}
          categories={categories}
          categoryLabels={categoryLabels}
          filteredItems={filteredItems}
          addOns={addOns}
          getQuantity={getQuantity}
          addToCart={addToCart}
          removeFromCart={removeFromCart}
          cartOpen={cartOpen}
          orderType={orderType}
          onOrderTypeChange={onOrderTypeChange}
          deliveryAddress={deliveryAddress}
          onDeliveryAddressChange={onDeliveryAddressChange}
          deliveryRecipientName={deliveryRecipientName}
          onDeliveryRecipientNameChange={onDeliveryRecipientNameChange}
          deliveryRecipientPhone={deliveryRecipientPhone}
          onDeliveryRecipientPhoneChange={onDeliveryRecipientPhoneChange}
          hasSelectedCustomer={Boolean(customer?.name && customer?.phone)}
          deliveryErrors={deliveryErrors}
          firstInvalidField={firstInvalidField}
          invalidFocusSeq={invalidFocusSeq}
        />

        {/* Mobile Cart Toggle */}
        <button
          type="button"
          className="fixed bottom-16 right-4 z-40 lg:hidden bg-[var(--aura-tertiary)] text-[var(--aura-on-tertiary)] min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full shadow-lg active:scale-90 transition-transform"
          onClick={() => setCartOpen(!cartOpen)}
          aria-label={cartOpen ? t('posNew.closeCart') : t('posNew.openCart')}
        >
          <span className="relative">
            <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="m1 1 4 0 2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/></svg>
            {cartItemCount > 0 && (
              <span className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-[var(--aura-surface-container-low)] text-[var(--aura-tertiary)] text-[10px] font-bold flex items-center justify-center">
                {cartItemCount}
              </span>
            )}
          </span>
        </button>

        <CartSidebar
          cart={cart}
          addToCart={addToCart}
          removeFromCart={removeFromCart}
          subtotal={subtotal}
          tax={tax}
          total={total}
          discount={discount}
          paymentMethod={activePaymentMethod}
          tables={tables}
          selectedTableId={selectedTableId}
          onSelectTable={onSelectTable}
          orderType={orderType}
          deliveryAddress={deliveryAddress}
          tableLabel={tableLabel}
          guestLabel={guestLabel}
          orderNumber={orderNumber}
          cartOpen={cartOpen}
          setCartOpen={setCartOpen}
          onCompleteOrder={handleCompleteOrder}
          onPayment={handlePaymentSelect}
          isCompleting={checkoutBusy}
          customer={customer}
          onCustomerFound={onCustomerFound}
          onClearCustomer={onClearCustomer}
          useCashback={useCashback}
          onToggleCashback={onToggleCashback}
          cashTendered={cashTendered}
          onCashTenderedChange={onCashTenderedChange}
        />
      </main>

      <POSFooter
        cartOpen={cartOpen}
        hasActiveShift={activeShift === undefined ? true : Boolean(activeShift)}
        onOpenDrawer={onOpenDrawer}
        onPrintReceipt={onPrintReceipt ? () => onPrintReceipt({ items: cart, subtotal, total }) : undefined}
        onEndShift={onEndShift}
      />
      <style>{POS_STYLES}</style>
    </div>
  );
}
