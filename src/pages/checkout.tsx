import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { HelmetHead } from '@/components/seo/HelmetHead';
import { StitchCheckoutNew, type CheckoutNewFormData, type CheckoutNewSummary } from '@/components/stitch/StitchCheckoutNew';
import { useCart } from '@/hooks/use-cart';
import { useOrderStore, useOrderStoreWithOfflineFlush } from '@/hooks/stores/use-order-store';
import { usePaymentStore } from '@/hooks/stores/use-payment-store';
import { isAllowedPaymentUrl } from '@/lib/safe-redirect';
import { clearCheckoutIntent, completeCheckout, resolveCheckoutOrder } from './checkout-intent';
import { checkoutIdentity, checkoutSnapshot } from './checkout-ownership';
import { reorderItems } from '@/hooks/stores/cart-reorder-helper';

export function CheckoutPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [payosError, setPayosError] = useState<string | null>(null);
  const [payosRetrying, setPayosRetrying] = useState(false);
  const submittingRef = useRef(false);
  const retryCreatePaymentLink = usePaymentStore((s) => s.retryCreatePaymentLink);
  const clearPaymentError = usePaymentStore((s) => s.clearPaymentError);
  const { t, i18n } = useTranslation('checkout');

  // Activate offline flush (no-op on online, flushes queued orders on reconnect)
  useOrderStoreWithOfflineFlush();

  const {
    items,
    totalItems,
    subtotal,
    deliveryFee,
    qualifiesForFreeDelivery,
    updateQuantity,
    removeItem,
    clearCart,
  } = useCart();

  /* ── Restore items when retrying a failed order (?order_id=...) with empty cart ── */
  const restoredOrderRef = useRef<string | null>(null);
  useEffect(() => {
    const paymentStatus = searchParams.get('payment');
    const orderId = searchParams.get('order_id')?.trim();
    if (!orderId || paymentStatus || items.length > 0 || restoredOrderRef.current === orderId) {
      return;
    }
    const identity = checkoutIdentity();
    let active = true;
    useOrderStore
      .getState()
      .fetchOrder(orderId)
      .then(() => {
        const order = useOrderStore.getState().currentOrder;
        if (!active || checkoutIdentity() !== identity || order?.id !== orderId || !Array.isArray(order.items)) return;
        restoredOrderRef.current = orderId;
        reorderItems(order.items, 'restore-if-empty');
      })
      .catch(() => {
        /* best-effort restore */
      });
    return () => {
      active = false;
    };
  }, [searchParams, items.length]);

  /* ── Handle redirect from checkout.html (PayOS return URL bridge) ── */
  useEffect(() => {
    const paymentStatus = searchParams.get('payment');
    const cancelled = searchParams.get('cancelled');
    const orderId = searchParams.get('order_id');

    if ((paymentStatus === 'pending' || paymentStatus === 'success') && orderId) {
      navigate(`/order-success?order_id=${orderId}`, { replace: true });
    }
    if (paymentStatus === 'failure' && orderId) {
      navigate(`/order-failure?order_id=${orderId}`, { replace: true });
    }
    if (cancelled === 'true') {
      setPayosError(t('paymentCancelled', 'Giao dịch chuyển khoản đã huỷ. Giỏ hàng vẫn được giữ nguyên, bạn có thể thử thanh toán lại qua PayOS.'));
    }
  }, [searchParams, navigate, t]);

  /* ── Build CheckoutNewSummary from cart store ── */
  const summary: CheckoutNewSummary = useMemo(() => ({
    items: items.map((item) => ({
      id: item.id,
      name: item.name,
      variant: item.modifiers?.join(' • ') || t('variantStandard'),
      notes: item.notes,
      quantity: item.quantity,
      price: item.price,
      imageUrl: item.image || '',
    })),
    subtotal,
    tax: 0,
    taxLabel: undefined,
    deliveryFee,
    deliveryLabel: qualifiesForFreeDelivery
      ? t('deliveryFree', 'Miễn phí giao hàng (từ 2 ly)')
      : t('deliveryFee', 'Phí giao hàng'),
    total: subtotal + deliveryFee,
  }), [items, subtotal, deliveryFee, qualifiesForFreeDelivery, t]);

  /* ── Place Order Handler ── */
  const handlePlaceOrder = useCallback(async (formData: CheckoutNewFormData) => {
    // Double-submit guard
    if (submittingRef.current) return;
    submittingRef.current = true;

    setPayosError(null);
    clearPaymentError();

    // Parse positive numeric table number from inputs like "Bàn 5", "15", "01", "t01-indoor", "12-vip"
    const rawTable = formData.tableNumber?.trim() || '';
    const numMatch = rawTable.match(/^(?:(?:bàn|ban|table|t)\s*[-#]?\s*)?0*([1-9]\d*)(?:[-_][a-z0-9]+)?$/i);
    const validTableNumber = numMatch ? numMatch[1] : null;

    // Never silently change a requested dine-in order into takeaway.
    if (formData.orderType === 'dine_in' && !validTableNumber) {
      setPayosError('Bàn không hợp lệ. Vui lòng chọn lại bàn trước khi đặt món. / Invalid table. Please select a valid table.');
      submittingRef.current = false;
      return;
    }
    const isRealDineIn = formData.orderType === 'dine_in';
    const effectiveOrderType: 'dine_in' | 'takeaway' | 'delivery' = formData.orderType || 'delivery';

    const effectiveShippingFee = effectiveOrderType === 'delivery'
      ? (totalItems >= 2 ? 0 : 15_000)
      : 0;
    const appliedDiscount = Math.max(0, Number(formData.discount || 0));
    const appliedCashback = Math.max(0, Math.floor(Number(formData.cashbackAmount || 0)));
    const appliedRedeemPoints = Math.max(0, Math.floor(Number(formData.redeemPoints || 0)));
    const effectiveTotal = Math.max(0, subtotal + effectiveShippingFee - appliedDiscount - appliedCashback - appliedRedeemPoints * 100);
    const normalizedPromoCode = formData.promoCode?.trim().toUpperCase() || undefined;

    const payload = {
      items: items.map((i) => {
        const baseProductId = (i.productId || i.id || '').trim();
        const itemModifiers = Array.isArray(i.modifiers) && i.modifiers.length > 0 ? i.modifiers : undefined;
        return {
          id: i.id,
          product_id: baseProductId,
          productId: baseProductId,
          name: i.name,
          price: i.price,
          quantity: i.quantity,
          ...(itemModifiers ? { modifiers: itemModifiers } : {}),
          notes: i.notes ?? '',
        };
      }),
      total: effectiveTotal,
      customer_name: formData.fullName,
      customer_phone: formData.phone,
      customer_email: '',
      customer_address: effectiveOrderType === 'delivery'
        ? formData.address
        : (isRealDineIn ? `Bàn ${validTableNumber}` : 'Nhận tại quầy bar AURA'),
      order_type: effectiveOrderType,
      ...(isRealDineIn && validTableNumber ? { table_id: validTableNumber } : {}),
      payment_method: formData.paymentMethod,
      notes: effectiveOrderType === 'dine_in'
        ? formData.notes
        : (formData.notes || '').replace(/^\[Đặt trước bàn:[^\]]*\]\s*(?:\|\s*)?/, '').trim(),
      delivery_time: 'now',
      shipping_fee: effectiveShippingFee,
      service_fee: 0,
      discount: appliedDiscount,
      ...(normalizedPromoCode ? { promo_code: normalizedPromoCode } : {}),
      ...(appliedCashback > 0 ? { use_cashback: true, cashback_amount: appliedCashback } : {}),
      ...(appliedRedeemPoints > 0 ? { redeem_points: appliedRedeemPoints } : {}),
      tip: 0,
    };

    try {
      const { order, identity, alreadyPaid } = await resolveCheckoutOrder({ payload, snapshot: checkoutSnapshot(items), identity: checkoutIdentity,
        createOrder: useOrderStore.getState().createOrder,
        creationError: () => useOrderStore.getState().error || t('failedToCreateOrder'),
      });
      const { id: orderId, total: serverTotal } = order;

      // Handle PayOS redirect with internal retry
      if (formData.paymentMethod === 'payos' && !alreadyPaid && serverTotal > 0) {
        setPayosRetrying(true);
        const url = await retryCreatePaymentLink(orderId, serverTotal);
        setPayosRetrying(false);
        if (checkoutIdentity() !== identity) throw new Error('Phiên đăng nhập đã thay đổi. Vui lòng thử lại.');
        if (url) {
          if (!isAllowedPaymentUrl(url)) {
            submittingRef.current = false;
            throw new Error(t('invalidPaymentUrl', 'Liên kết thanh toán không hợp lệ.'));
          }
          window.location.href = url;
          return;
        }
        submittingRef.current = false;
        throw new Error(usePaymentStore.getState().error || t('paymentLinkFailed'));
      }

      // Acknowledge COD or an already settled retry, then show its confirmation.
      await completeCheckout(orderId);
      if (checkoutIdentity() !== identity) throw new Error('Phiên đăng nhập đã thay đổi. Vui lòng thử lại.');
      navigate(`/order-success?order_id=${orderId}`);
    } catch (err) {
      setPayosRetrying(false);
      submittingRef.current = false;
      throw err; // StitchCheckout catches and displays the error
    }
  }, [items, subtotal, totalItems, clearPaymentError, navigate, retryCreatePaymentLink, t]);

  const isRedirecting = Boolean(searchParams.get('payment') && searchParams.get('order_id'));

  return (
    <>
      <HelmetHead
        title={t('checkoutSeoTitle', 'Thanh Toán — AURA CAFE')}
        description={t('checkoutSeoDescription', 'Thanh toán đơn hàng tại AURA CAFE')}
        canonical="/checkout"
      />
      <StitchCheckoutNew
        summary={summary}
        isLoading={payosRetrying || isRedirecting}
        isProcessing={payosRetrying}
        error={payosError}
        onPlaceOrder={handlePlaceOrder}
        locale={i18n?.language || 'vi'}
        onUpdateQuantity={updateQuantity}
        onRemoveItem={removeItem}
        onClearCart={() => { clearCheckoutIntent(); clearCart(); }}
      />
    </>
  );
}

export default CheckoutPage;
