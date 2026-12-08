/**
 * OrderSuccessPage — Order confirmation screen for AURA CAFE
 *
 * Stitch design: nocturnal nebula WebGL background, dark navy glassmorphism,
 * chrome/silver + warm bronze accent colors.
 *
 * Source: stitch-exports/order-success/design.html
 *
 * Features:
 * - Full-screen WebGL nebula shader background (from Stitch design)
 * - Animated success checkmark with pulse ring
 * - Glass card with order summary (ID, total, payment, status)
 * - Status progress tracker (pending -> confirmed -> preparing -> ready -> delivered)
 * - Next steps list
 * - SSE subscription with polling fallback (10 min timeout)
 * - Loading, error, empty states
 * - Contact links (phone, Zalo, SMS)
 * - Mobile-first responsive
 */

'use client';

import { useSearchParams, useNavigate } from 'react-router-dom';
import { useEffect, useCallback, useMemo, useState } from 'react';
import { HelmetHead } from '@/components/seo/HelmetHead';
import { useOrderObservation } from '@/hooks/use-order-observation';
import { reorderItems } from '@/hooks/stores/cart-reorder-helper';
import { useToast } from '@/components/ui/toast';
import { StitchOrderSuccessNew, type OrderSuccessNewData } from '@/components/stitch/StitchOrderSuccessNew';
import { apiFetch } from '@/lib/api-client';
import { isAllowedPaymentUrl } from '@/lib/safe-redirect';
import { getGuestOrderToken, rememberGuestOrderToken, stripOrderTokenFromBrowserUrl } from '@/lib/guest-order-token';
import { completeCheckout } from './checkout-intent';

/* ---- Types --------------------------------------------------------- */

export interface OrderSuccessPageProps {
  locale?: string;
}

/* ---- Inline components removed: StitchOrderSuccessNew provides its own loading/error/empty states ---- */

/* =====================================================================
   Main Component — delegates rendering to StitchOrderSuccessNew
   ===================================================================== */

export function OrderSuccessPage(_props: Readonly<OrderSuccessPageProps>) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const orderId = searchParams.get('order_id');
  const queryOrderToken = searchParams.get('order_token');
  useEffect(() => {
    if (orderId && queryOrderToken) {
      rememberGuestOrderToken(orderId, queryOrderToken);
      stripOrderTokenFromBrowserUrl();
    }
  }, [orderId, queryOrderToken]);
  const POLL_TIMEOUT_MS = 10 * 60 * 1000; // 10 min

  const { matchedOrder, loading, error, refresh: handleRetry } =
    useOrderObservation(orderId, {
      timeoutMs: POLL_TIMEOUT_MS,
      orderToken: queryOrderToken,
    });

  const [isRetryingPayment, setIsRetryingPayment] = useState(false);

  useEffect(() => {
    if (!orderId || !matchedOrder) return;
    const normalizedPaymentStatus = String(matchedOrder.paymentStatus ?? '').toLowerCase();
    const isPaymentConfirmed = ['paid', 'completed', 'refunded', 'partially_refunded'].includes(normalizedPaymentStatus);
    const isCodConfirmed = String(matchedOrder.paymentMethod ?? '').toLowerCase() === 'cod';
<<<<<<< HEAD
    if (isPaymentConfirmed || isCodConfirmed) {
      acknowledgeCheckoutOrder(orderId);
      try {
        localStorage.removeItem('pendingOrder');
        localStorage.removeItem('aura_active_booking');
        localStorage.removeItem('aura_checkout_form');
        sessionStorage.removeItem('aura_last_order');
      } catch { /* storage unavailable */ }
      // Clear cart only once the confirmed order has been acknowledged,
      // so unrelated cart items from other sessions are not wiped.
      useCartStore.getState().clearCart();
    }
=======
    if ((isPaymentConfirmed || isCodConfirmed) && matchedOrder.id === orderId) void completeCheckout(orderId);
>>>>>>> dfd834c3 (fix: preserve customer checkout state and correct staff reporting)
  }, [orderId, matchedOrder]);

  // Navigation callbacks for StitchOrderSuccessNew
  const handleBack = useCallback(() => {
    navigate('/menu');
  }, [navigate]);

  const handleAccount = useCallback(() => {
    navigate('/account');
  }, [navigate]);

  const handleTrackOrder = useCallback(() => {
    if (orderId) {
      navigate(`/track-order?id=${orderId}`);
    }
  }, [navigate, orderId]);

  // Quick Reorder: load previous order items into cart and go to menu
  const { showToast } = useToast();
  const handleReorder = useCallback(() => {
<<<<<<< HEAD
    if (!currentOrder?.items?.length) return;
    clearCart();
    currentOrder.items.forEach((item) => {
      const rawItem = item as unknown as Record<string, unknown>;
      // Prefer catalog references so checkout can match back to the menu.
      const resolvedProductId = String(
        rawItem.menuItemId ?? rawItem.productId ?? rawItem.product_id ?? rawItem.id ?? item.name,
      ).trim();
      const modifierNames = (item.modifiers ?? []).map((m) => String(m.name));
      const priceCents = item.unitPriceCents ?? Number(rawItem.unit_price ?? rawItem.price ?? 0);
      for (let i = 0; i < item.quantity; i++) {
        addItem({
          id: `${resolvedProductId}${modifierNames.join('-')}`,
          productId: resolvedProductId || undefined,
          name: item.name,
          price: priceCents,
          modifiers: modifierNames,
          notes: item.notes ?? undefined,
        });
      }
    });
=======
    if (!matchedOrder || !reorderItems(matchedOrder.items)) {
      showToast('Không thể đặt lại đơn này. Giỏ hàng chưa thay đổi.', 'error');
      return;
    }
>>>>>>> dfd834c3 (fix: preserve customer checkout state and correct staff reporting)
    showToast('Đã thêm lại vào giỏ hàng', 'success');
    navigate('/menu');
  }, [matchedOrder, showToast, navigate]);

  const handleRetryPayment = useCallback(async () => {
    if (!matchedOrder?.id || isRetryingPayment) return;
    setIsRetryingPayment(true);
    try {
      const guestToken = queryOrderToken || getGuestOrderToken(matchedOrder.id);
      const totalAmount = Math.round(
        matchedOrder.totalAmount ?? (matchedOrder as unknown as { total?: number }).total ?? 0
      );
      const res = await apiFetch<{
        checkoutUrl?: string;
        checkout_url?: string;
        payment_url?: string;
        data?: { checkoutUrl?: string; paymentUrl?: string };
      }>('/api/payment/create-link', {
        method: 'POST',
        headers: guestToken ? { 'X-Order-Token': guestToken } : undefined,
        body: JSON.stringify({
          order_id: matchedOrder.id,
          amount: totalAmount,
          description: `Order #${matchedOrder.orderNumber || matchedOrder.id.slice(0, 8)}`,
          regenerate: true,
        }),
      });
      const targetUrl =
        res.checkoutUrl || res.checkout_url || res.payment_url || res.data?.checkoutUrl || res.data?.paymentUrl;
      let safeTargetUrl: string | null = null;
      if (typeof targetUrl === 'string' && targetUrl.trim()) {
        try {
          const parsed = new URL(targetUrl.trim(), window.location.origin);
          if (isAllowedPaymentUrl(parsed.toString(), window.location.origin)) {
            safeTargetUrl = parsed.toString();
          }
        } catch {
          safeTargetUrl = null;
        }
      }
      if (!safeTargetUrl) {
        showToast('Không thể tạo liên kết thanh toán PayOS. Vui lòng thử lại.', 'error');
        return;
      }
      window.location.assign(safeTargetUrl);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Không thể tạo liên kết thanh toán PayOS.',
        'error'
      );
    } finally {
      setIsRetryingPayment(false);
    }
  }, [matchedOrder, isRetryingPayment, queryOrderToken, showToast]);

  const orderForDisplay = matchedOrder && matchedOrder.items.length > 0
    ? matchedOrder
    : null;
  const missingOrderItems = Boolean(
    orderId && matchedOrder && matchedOrder.items.length === 0 && !loading
  );
  const orderLoadError = error || (missingOrderItems
    ? 'Không tải được chi tiết món trong đơn. Vui lòng thử lại.'
    : null);

  // Map canonical CustomerOrder to the presentation view model.
  // Money is stored in cents server-side; convert once at this boundary.
  const orderSuccessData: OrderSuccessNewData | null = useMemo(() => {
    if (orderForDisplay) {
      const rawOrder = orderForDisplay as unknown as Record<string, unknown>;
      const customerName =
        typeof rawOrder.customerName === 'string'
          ? rawOrder.customerName
          : typeof rawOrder.customer_name === 'string'
            ? rawOrder.customer_name
            : '';
      const pointsEarned =
        typeof rawOrder.pointsEarned === 'number'
          ? rawOrder.pointsEarned
          : typeof rawOrder.points_earned === 'number'
            ? rawOrder.points_earned
            : undefined;
      const cashbackEarned =
        typeof rawOrder.cashbackEarned === 'number'
          ? rawOrder.cashbackEarned
          : typeof rawOrder.cashback_earned === 'number'
            ? rawOrder.cashback_earned
            : undefined;
      return {
        orderId: orderForDisplay.orderNumber || orderForDisplay.id || '---',
        items: orderForDisplay.items.map((item, index) => ({
          id: `${orderForDisplay.id}-${index}`,
          name: item.name,
          quantity: item.quantity,
          price: item.unitPriceCents ?? (item as unknown as { price?: number }).price ?? 0,
        })),
        total: orderForDisplay.totalAmount ?? (orderForDisplay as unknown as { total?: number }).total ?? 0,
        estimatedMinutes: orderForDisplay.estimatedMinutes,
        status: orderForDisplay.status,
        paymentStatus: orderForDisplay.paymentStatus,
        paymentMethod: orderForDisplay.paymentMethod,
        locationName: 'AURA CAFE',
        customerName,
        table: orderForDisplay.table?.name,
        pointsEarned,
        cashbackEarned,
      };
    }
    return null;
  }, [orderForDisplay]);

  return (
    <>
      <HelmetHead
        title="Order Success — AURA CAFE"
        description="Your order has been placed successfully! Don hang cua ban da duoc dat thanh cong!"
      />
      <StitchOrderSuccessNew
        order={orderSuccessData}
        isLoading={Boolean(orderId) && !orderSuccessData && !orderLoadError}
        error={orderSuccessData ? null : orderLoadError}
        onBack={handleBack}
        onAccount={handleAccount}
        onTrackOrder={handleTrackOrder}
        onRefresh={handleRetry}
        onReorder={handleReorder}
        onRetryPayment={handleRetryPayment}
        isRetryingPayment={isRetryingPayment}
      />
    </>
  );
}

export default OrderSuccessPage;
