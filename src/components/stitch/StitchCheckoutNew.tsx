import { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { User, Wallet as _Wallet, Award, CreditCard, ArrowLeft } from 'lucide-react';
import { readClientSession, readSessionSnapshot } from '@/lib/client-session';
import { beginWalletCartTransfer } from '@/lib/wallet-transfer';
import { useCartStore } from '@/hooks/stores/use-cart-store';

import { CheckoutNewSkeleton } from './StitchCheckoutNew-skeleton';
import { EmptyCartState } from './StitchCheckoutNew-empty-state';
import { Field } from './StitchCheckoutNew-field';
import { PaymentMethodSelector } from './StitchCheckoutNew-payment-selector';
import { OrderSummaryPanel } from './StitchCheckoutNew-order-summary';
import { CheckoutFooter } from './StitchCheckoutNew-footer';

import { cn } from '@/lib/cn';
import { apiFetch } from '@/lib/api-client';
import { useAuthStore } from '@/hooks/stores/use-auth-store';
import type {
  StitchCheckoutNewProps,
  CheckoutNewFormData,
  CheckoutNewSummary,
  PaymentMethod,
  OrderType,
} from './StitchCheckoutNew-types';

interface LoyaltyLookupResult {
  tier: string;
  tier_vi: string;
  balance: number;
  loyalty_points: number;
  member_since: string;
}

// Re-export types for backward compatibility
export type {
  CheckoutNewItem,
  CheckoutNewSummary,
  CheckoutNewFormData,
  StitchCheckoutNewProps,
  OrderType,
} from './StitchCheckoutNew-types';

function getInitialCheckoutForm(): {
  form: CheckoutNewFormData;
  booking: { fullName?: string; phone?: string; tableNumber?: string; zone?: string; time?: string } | null;
} {
  const defaultForm: CheckoutNewFormData = {
    fullName: '',
    phone: '',
    address: '',
    notes: '',
    paymentMethod: 'payos',
    orderType: 'delivery',
    tableNumber: '',
  };

  if (typeof window === 'undefined') {
    return { form: defaultForm, booking: null };
  }

  try {
    let booking: { fullName?: string; phone?: string; tableNumber?: string; zone?: string; time?: string } | null = null;
    const activeBookingRaw = localStorage.getItem('aura_active_booking');
    if (activeBookingRaw) {
      booking = JSON.parse(activeBookingRaw);
    }

    const savedFormRaw = localStorage.getItem('aura_checkout_form');
    const savedForm = savedFormRaw ? JSON.parse(savedFormRaw) : null;

    const savedProfileRaw = localStorage.getItem('aura_saved_customer');
    const savedProfile = savedProfileRaw ? JSON.parse(savedProfileRaw) : null;

    const params = new URLSearchParams(window.location.search);
    const urlTable = (params.get('table') || params.get('ban') || '').trim();
    const urlPromo = params.get('promo') || localStorage.getItem('aura_selected_promo_code') || '';
    const rawUrlMethod = (params.get('method') || '').trim().toLowerCase();
    const urlMethod: PaymentMethod | null =
      rawUrlMethod === 'payos' || rawUrlMethod === 'vietqr'
        ? 'payos'
        : rawUrlMethod === 'cod' || rawUrlMethod === 'cash'
          ? 'cod'
          : null;

    const merged: CheckoutNewFormData = {
      ...defaultForm,
      ...(urlPromo ? { promoCode: urlPromo } : {}),
      ...(savedProfile ? {
        fullName: savedProfile.fullName || '',
        phone: savedProfile.phone || '',
        address: savedProfile.address || '',
      } : {}),
      ...(savedForm ? savedForm : {}),
      ...(urlMethod ? { paymentMethod: urlMethod } : {}),
    };
    if (merged.paymentMethod !== 'payos' && merged.paymentMethod !== 'cod') {
      merged.paymentMethod = 'payos';
    }

    if (booking) {
      const physicalRe = /^(?:(?:bàn|ban|table|t)\s*[-#]?\s*)?0*([1-9]\d*)(?:[-_][a-z0-9]+)?$/i;
      const rawTableNum = (booking.tableNumber || '').trim();
      const rawTableId = ((booking as unknown as { tableId?: string }).tableId || '').trim();
      const physicalTable = physicalRe.test(rawTableNum)
        ? rawTableNum
        : physicalRe.test(rawTableId)
          ? rawTableId
          : '';
      merged.orderType = 'dine_in';
      if (booking.fullName) merged.fullName = booking.fullName;
      if (booking.phone) merged.phone = booking.phone;
      if (physicalTable) merged.tableNumber = physicalTable;
      if (!merged.notes && booking.zone) {
        merged.notes = `[Đặt trước bàn: ${physicalTable || rawTableNum} - ${booking.zone}]`;
      }
    }

    if (urlTable) {
      merged.orderType = 'dine_in';
      merged.tableNumber = urlTable;
    }

    if (merged.orderType === 'delivery' && merged.paymentMethod === 'cod') {
      merged.paymentMethod = 'payos';
    }

    return { form: merged, booking };
  } catch {
    return { form: defaultForm, booking: null };
  }
}

export function StitchCheckoutNew({
  summary,
  isLoading = false,
  isProcessing = false,
  error = null,
  onPlaceOrder,
  locale = 'vi',
  onUpdateQuantity,
  onRemoveItem,
  onClearCart,
}: Readonly<StitchCheckoutNewProps>) {
  const { t } = useTranslation();
  const [initialState] = useState(() => getInitialCheckoutForm());
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(initialState.form.paymentMethod || 'payos');
  const [orderType, setOrderType] = useState<OrderType>(initialState.form.orderType || 'delivery');
  const [form, setForm] = useState<CheckoutNewFormData>(initialState.form);
  const [activeBooking, _setActiveBooking] = useState(initialState.booking);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [loyalty, setLoyalty] = useState<LoyaltyLookupResult | null>(null);
  const [isLookingUp, setIsLookingUp] = useState(false);
  const [useCashback, setUseCashback] = useState(false);
  const [useLoyaltyPoints, setUseLoyaltyPoints] = useState(false);
  const initialQueryPromo = typeof window !== 'undefined'
    ? (new URLSearchParams(window.location.search).get('promo') || '').trim().toUpperCase()
    : '';
  const [promoInput, setPromoInput] = useState<string>(initialQueryPromo || initialState.form.promoCode || '');
  const [appliedPromoCode, setAppliedPromoCode] = useState<string>('');
  const [appliedDiscount, setAppliedDiscount] = useState<number>(0);
  const [promoMessage, setPromoMessage] = useState<string | null>(null);
  const [promoError, setPromoError] = useState<string | null>(null);
  const [isValidatingPromo, setIsValidatingPromo] = useState(false);
  const lookupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevSubtotalRef = useRef<number | undefined>(summary?.subtotal);

  const handleWalletLoginClick = useCallback((event: React.MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const session = readClientSession();
    const snapshot = readSessionSnapshot(session);
    const cartItems = useCartStore.getState().items;
    const token = beginWalletCartTransfer(cartItems, snapshot.tenantId);
    window.location.href = `/account?walletCart=${token}`;
  }, []);

  // Delivery orders require prepaid PayOS; auto-switch away from COD
  useEffect(() => {
    if (orderType === 'delivery' && paymentMethod === 'cod') {
      setPaymentMethod('payos');
    }
  }, [orderType, paymentMethod]);

  // Clear applied promo discount and stale form.promoCode when cart subtotal changes
  useEffect(() => {
    const currentSubtotal = summary?.subtotal;
    if (prevSubtotalRef.current !== undefined && currentSubtotal !== prevSubtotalRef.current) {
      if (appliedDiscount > 0 || appliedPromoCode || form.promoCode) {
        setAppliedDiscount(0);
        setAppliedPromoCode('');
        setPromoMessage(null);
        setForm((prev) => ({ ...prev, promoCode: undefined, discount: 0 }));
      }
    }
    prevSubtotalRef.current = currentSubtotal;
  }, [summary?.subtotal, appliedDiscount, appliedPromoCode, form.promoCode]);

  // Loyalty lookup: query authenticated customer summary (supports both HttpOnly cookie and bearer auth)
  const authUser = useAuthStore((s) => s.user);
  const hasAuthSession = Boolean(authUser) || (typeof window !== 'undefined' && Boolean(localStorage.getItem('aura_auth_token')));
  const lookupLoyalty = useCallback(async (phone: string) => {
    const digits = phone.replace(/\D/g, '');
    const sessionPresent = Boolean(authUser) || (typeof window !== 'undefined' && Boolean(localStorage.getItem('aura_auth_token')));
    if (digits.length < 9 || digits.length > 12 || !sessionPresent) {
      setLoyalty(null);
      return;
    }
    setIsLookingUp(true);
    try {
      const res = await apiFetch<{ ok?: boolean; success?: boolean; member?: LoyaltyLookupResult; data?: Record<string, unknown> }>(
        '/api/loyalty/summary'
      );
      if (res?.member) {
        setLoyalty(res.member);
      } else if (res?.data) {
        const d = res.data;
        const wallet = d.wallet as Record<string, unknown> | undefined;
        const tierConfig = d.tier_config as Record<string, unknown> | undefined;
        setLoyalty({
          tier: String(d.tier ?? 'bronze'),
          tier_vi: String(d.tier_vi ?? tierConfig?.display_name_vi ?? d.tier ?? 'Đồng'),
          balance: Number(wallet?.balance ?? d.cashback_balance ?? d.balance ?? 0),
          loyalty_points: Number(d.total_points ?? d.points ?? d.loyalty_points ?? 0),
          member_since: String(d.member_since ?? ''),
        });
      } else {
        setLoyalty(null);
      }
    } catch {
      setLoyalty(null);
    } finally {
      setIsLookingUp(false);
    }
  }, [authUser]);

  useEffect(() => {
    if (lookupTimerRef.current) clearTimeout(lookupTimerRef.current);
    lookupTimerRef.current = setTimeout(() => lookupLoyalty(form.phone), 400);
    return () => {
      if (lookupTimerRef.current) clearTimeout(lookupTimerRef.current);
    };
  }, [form.phone, lookupLoyalty]);

  // Keep localStorage updated on every form change to prevent loss on navigation
  useEffect(() => {
    try {
      const payloadToSave: CheckoutNewFormData = {
        ...form,
        paymentMethod,
        orderType,
      };
      localStorage.setItem('aura_checkout_form', JSON.stringify(payloadToSave));
      if (form.fullName || form.phone || form.address) {
        localStorage.setItem(
          'aura_saved_customer',
          JSON.stringify({
            fullName: form.fullName,
            phone: form.phone,
            address: form.address,
          })
        );
      }
    } catch {
      /* ignore storage quota */
    }
  }, [form, paymentMethod, orderType]);

  useEffect(() => {
    return () => {
      if (lookupTimerRef.current) clearTimeout(lookupTimerRef.current);
    };
  }, []);

  if (isLoading || !summary) return <CheckoutNewSkeleton />;
  if (summary.items.length === 0) return <EmptyCartState />;

  const displayError = error || submitError;

  const effectiveDeliveryFee = orderType === 'delivery' ? summary.deliveryFee : 0;
  const effectiveDeliveryLabel = orderType === 'delivery'
    ? summary.deliveryLabel
    : (orderType === 'dine_in'
      ? (locale?.startsWith('vi') ? 'Dùng tại quán (0₫)' : 'Dine-in ($0.00)')
      : (locale?.startsWith('vi') ? 'Mang về (0₫)' : 'Takeaway ($0.00)'));
  const effectiveDiscount = appliedDiscount > 0 ? appliedDiscount : (summary.discount || 0);
  const effectivePromoCode = appliedPromoCode || summary.promoCode;
  const payableBeforeCashback = Math.max(0, summary.subtotal + (summary.tax || 0) + effectiveDeliveryFee - effectiveDiscount);
  const rawMaxCashback = loyalty && loyalty.balance > 0
    ? Math.min(Math.floor(loyalty.balance), payableBeforeCashback)
    : 0;
  const maxUsableCashback =
    paymentMethod === 'payos' &&
    rawMaxCashback > 0 &&
    payableBeforeCashback - rawMaxCashback > 0 &&
    payableBeforeCashback - rawMaxCashback < 1000
      ? Math.max(0, payableBeforeCashback - 1000)
      : rawMaxCashback;
  const appliedCashbackAmount = useCashback ? maxUsableCashback : 0;
  const remainingAfterCashback = Math.max(0, payableBeforeCashback - appliedCashbackAmount);
  // Backend caps loyalty points redemption at 50% of subtotal and remaining subtotal payable (100 VND/point).
  const remainingSubtotalPayable = Math.max(0, summary.subtotal - effectiveDiscount);
  const maxSubtotalRedeemVnd = Math.floor(summary.subtotal * 0.5);
  const maxPointsByOrder = Math.floor(
    Math.min(remainingAfterCashback, remainingSubtotalPayable, maxSubtotalRedeemVnd) / 100,
  );
  const maxRedeemablePoints = loyalty && loyalty.loyalty_points > 0
    ? Math.max(0, Math.min(Math.floor(loyalty.loyalty_points), maxPointsByOrder))
    : 0;
  const appliedRedeemPoints = useLoyaltyPoints ? maxRedeemablePoints : 0;
  const appliedPointsDiscount = appliedRedeemPoints * 100;
  const effectiveTotal = Math.max(0, remainingAfterCashback - appliedPointsDiscount);

  const activeSummary: CheckoutNewSummary = {
    ...summary,
    deliveryFee: effectiveDeliveryFee,
    deliveryLabel: effectiveDeliveryLabel,
    ...(effectiveDiscount + appliedCashbackAmount + appliedPointsDiscount > 0
      ? { discount: effectiveDiscount + appliedCashbackAmount + appliedPointsDiscount }
      : {}),
    ...(effectivePromoCode ? { promoCode: effectivePromoCode } : {}),
    total: effectiveTotal,
  };

  const clearPromoState = () => {
    setAppliedPromoCode('');
    setAppliedDiscount(0);
    setForm((prev) => ({ ...prev, promoCode: undefined, discount: 0 }));
    try {
      localStorage.removeItem('aura_selected_promo_code');
    } catch {
      /* ignore storage errors */
    }
  };

  const handleApplyPromo = async () => {
    const code = promoInput.trim().toUpperCase();
    setPromoMessage(null);
    setPromoError(null);
    if (!code) {
      clearPromoState();
      return;
    }
    setIsValidatingPromo(true);
    try {
      const res = await apiFetch<{
        success?: boolean;
        data?: { valid?: boolean; code?: string; discount_amount?: number; percent?: number; max_discount?: number; reason?: string };
      }>('/api/promotions/validate', {
        method: 'POST',
        body: JSON.stringify({
          code,
          order_total: summary.subtotal,
          customer_name: form.fullName.trim(),
          customer_phone: form.phone.replace(/\s/g, ''),
        }),
      });
      const data = res?.data;
      if (data?.valid) {
        const discountAmt = Number(data.discount_amount ?? 0);
        const validCode = data.code || code;
        setAppliedPromoCode(validCode);
        setAppliedDiscount(discountAmt);
        setForm((prev) => ({ ...prev, promoCode: validCode, discount: discountAmt }));
        setPromoMessage(`Đã áp dụng mã ${validCode} (-${discountAmt.toLocaleString('vi-VN')}₫)`);
      } else {
        clearPromoState();
        setPromoError(data?.reason || 'Mã ưu đãi không hợp lệ hoặc không đủ điều kiện');
      }
    } catch (err) {
      clearPromoState();
      setPromoError(err instanceof Error ? err.message : 'Không thể kiểm tra mã ưu đãi');
    } finally {
      setIsValidatingPromo(false);
    }
  };

  // VN mobile numbers: exactly 10 digits starting with 0
  const isFullNameValid = form.fullName.trim().length > 0;
  const isPhoneValid = /^0\d{9}$/.test(form.phone.replace(/\s/g, ''));
  const isAddressMissing = orderType === 'delivery' && !form.address.trim();
  const isTableMissing = orderType === 'dine_in' && !form.tableNumber?.trim();
  const canSubmit = isFullNameValid && isPhoneValid && !isAddressMissing && !isTableMissing;
  const processing = isProcessing || isSubmitting;

  const updateField = <K extends keyof CheckoutNewFormData>(
    key: K,
    value: CheckoutNewFormData[K],
  ) => setForm((prev) => ({ ...prev, [key]: value }));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    if (!canSubmit) {
      setSubmitError(
        !isFullNameValid
          ? t('stitch.fullNameRequired', 'Vui lòng nhập họ và tên')
          : !isPhoneValid
            ? t('stitch.phoneInvalid', 'Số điện thoại không hợp lệ (VD: 0901234567)')
            : isAddressMissing
              ? t('stitch.addressRequired', 'Vui lòng nhập địa chỉ giao hàng')
              : t('stitch.tableRequired', 'Vui lòng nhập số bàn'),
      );
      return;
    }
    setIsSubmitting(true);
    try {
      const { promoCode: _ignoredPromo, discount: _ignoredDiscount, ...cleanForm } = form;
      await onPlaceOrder({
        ...cleanForm,
        paymentMethod,
        orderType,
        ...(effectivePromoCode ? { promoCode: effectivePromoCode, discount: effectiveDiscount } : {}),
        ...(appliedCashbackAmount > 0 ? { useCashback: true, cashbackAmount: appliedCashbackAmount } : {}),
        ...(appliedRedeemPoints > 0 ? { redeemPoints: appliedRedeemPoints } : {}),
      });
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : t('stitch.orderFailed', 'Đặt hàng thất bại'),
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      className="min-h-screen bg-[var(--aura-surface-container)] font-body text-[16px] leading-[1.6] text-[var(--aura-chrome-bright, #e5e2e1)] overflow-x-hidden"
    >
      {/* TopAppBar provided by CustomerShell */}
      <main className="py-8 pb-32 px-4 sm:px-6 lg:px-10 max-w-7xl mx-auto">
        {/* Back Link to Menu */}
        <div className="mb-6">
          <a
            href="/menu"
            className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-[var(--aura-chrome-mid)] hover:text-white transition-colors group"
          >
            <ArrowLeft className="w-4 h-4 group-hover:-translate-x-1 transition-transform" />
            <span>{locale?.startsWith('vi') ? 'Quay lại Thực Đơn / Chọn Thêm Món' : t('stitch.backToMenu', 'Quay lại Thực Đơn')}</span>
          </a>
        </div>

        <h1 className="font-display text-[32px] sm:text-[40px] lg:text-[48px] leading-[1.1] tracking-[-0.02em] font-medium text-[var(--aura-chrome-bright)] mb-12">
          {locale?.startsWith('vi') ? 'Xác Nhận Đơn Hàng & Thanh Toán' : t('stitch.confirmOrder', 'Xác Nhận Đơn Hàng & Thanh Toán')}
        </h1>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10">
          <div className="lg:col-span-7 space-y-10">
            {/* Order Type Selection */}
            <section className="p-6 rounded-2xl bg-white/[0.02] border border-[rgba(var(--aura-chrome-light),0.15)]">
              <label className="block font-body text-[14px] leading-[1.2] font-medium tracking-[0.1em] uppercase text-[var(--aura-chrome-soft)] mb-4">
                Hình Thức Nhận Món / Order Type
              </label>
              <div className="grid grid-cols-3 gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setOrderType('delivery');
                    updateField('orderType', 'delivery');
                    updateField('tableNumber', '');
                    updateField('notes', (form.notes || '').replace(/^\[Đặt trước bàn:[^\]]*\]\s*(?:\|\s*)?/, '').trim());
                  }}
                  className={cn(
                    'py-3.5 px-3 rounded-xl border text-sm font-medium transition-all text-center flex flex-col items-center gap-1.5 cursor-pointer',
                    orderType === 'delivery'
                      ? 'border-[var(--aura-chrome-bright)] bg-[rgba(var(--aura-chrome-light),0.15)] text-[var(--aura-chrome-bright)] shadow-[0_0_15px_rgba(var(--aura-chrome-light),0.2)]'
                      : 'border-white/[0.1] bg-white/[0.02] text-[var(--aura-chrome-soft)] hover:border-white/[0.2]'
                  )}
                >
                  <span className="text-2xl">🛵</span>
                  <span className="font-semibold">Giao tận nơi</span>
                  <span className="text-[11px] opacity-70">Freeship từ 2 ly (Sa Đéc)</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setOrderType('takeaway');
                    updateField('orderType', 'takeaway');
                    updateField('tableNumber', '');
                    updateField('notes', (form.notes || '').replace(/^\[Đặt trước bàn:[^\]]*\]\s*(?:\|\s*)?/, '').trim());
                  }}
                  className={cn(
                    'py-3.5 px-3 rounded-xl border text-sm font-medium transition-all text-center flex flex-col items-center gap-1.5 cursor-pointer',
                    orderType === 'takeaway'
                      ? 'border-[var(--aura-chrome-bright)] bg-[rgba(var(--aura-chrome-light),0.15)] text-[var(--aura-chrome-bright)] shadow-[0_0_15px_rgba(var(--aura-chrome-light),0.2)]'
                      : 'border-white/[0.1] bg-white/[0.02] text-[var(--aura-chrome-soft)] hover:border-white/[0.2]'
                  )}
                >
                  <span className="text-2xl">🛍️</span>
                  <span className="font-semibold">Mang đi</span>
                  <span className="text-[11px] opacity-70">Lấy tại quầy bar</span>
                </button>

                <button
                  type="button"
                  onClick={() => { setOrderType('dine_in'); updateField('orderType', 'dine_in'); }}
                  className={cn(
                    'py-3.5 px-3 rounded-xl border text-sm font-medium transition-all text-center flex flex-col items-center gap-1.5 cursor-pointer',
                    orderType === 'dine_in'
                      ? 'border-[var(--aura-chrome-bright)] bg-[rgba(var(--aura-chrome-light),0.15)] text-[var(--aura-chrome-bright)] shadow-[0_0_15px_rgba(var(--aura-chrome-light),0.2)]'
                      : 'border-white/[0.1] bg-white/[0.02] text-[var(--aura-chrome-soft)] hover:border-white/[0.2]'
                  )}
                >
                  <span className="text-2xl">☕</span>
                  <span className="font-semibold">Tại quán</span>
                  <span className="text-[11px] opacity-70">Chọn số bàn</span>
                </button>
              </div>
            </section>

            <section>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-6">
                <h2 className="font-display text-[32px] leading-[1.2] font-medium text-[var(--aura-text-body, #c6c6c7)] flex items-center gap-3">
                  <User className="w-8 h-8" aria-hidden="true" />
                  {t('stitch.customerInfo', 'Thông Tin Khách Hàng')}
                </h2>
                {activeBooking && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#4A7C59]/20 border border-[#4A7C59]/40 text-[#4A7C59] text-xs font-semibold self-start sm:self-auto">
                    <span>✨</span> Đang đặt món cho {activeBooking.tableNumber ? `Bàn ${activeBooking.tableNumber}` : 'Bàn đã đặt'}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <Field
                  label={locale?.startsWith('vi') ? 'Họ và Tên' : t('stitch.fullName', 'Full Name')}
                  placeholder={locale?.startsWith('vi') ? 'Ví dụ: Nguyễn Văn A' : 'Julian Vane'}
                  value={form.fullName}
                  onChange={(v) => updateField('fullName', v)}
                />
                <div>
                  <Field
                    label={locale?.startsWith('vi') ? 'Số Điện Thoại' : t('stitch.phone', 'Phone Number')}
                    placeholder="0901 234 567"
                    value={form.phone}
                    onChange={(v) => updateField('phone', v)}
                    type="tel"
                  />
                  <p className="mt-1.5 text-xs text-[var(--aura-chrome-bright)]/80 flex items-center gap-1">
                    <span>✨</span>
                    <span>Tự động tích điểm & hoàn tiền vào Ví Aura (1.0x - 1.5x)</span>
                  </p>
                  {form.phone && !isPhoneValid && (
                    <p className="mt-1 text-xs text-red-400" data-testid="phone-error">
                      {t('stitch.phoneInvalid', 'Số điện thoại không hợp lệ (VD: 0901234567)')}
                    </p>
                  )}

                  {!hasAuthSession && isPhoneValid && (
                    <div
                      data-testid="checkout-guest-loyalty-cta"
                      className="mt-2 rounded-xl border border-[#C69C6D]/30 bg-[#C69C6D]/10 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--aura-chrome-bright)]"
                    >
                      <span>Bạn có Ví Hoàn Tiền AURA? Đăng nhập nhanh để kiểm tra &amp; trừ trực tiếp vào đơn.</span>
                      <a
                        href="/account"
                        onClick={handleWalletLoginClick}
                        className="font-bold text-[#C69C6D] hover:underline shrink-0 cursor-pointer"
                      >
                        Đăng nhập tra cứu ví →
                      </a>
                    </div>
                  )}

                  {/* Loyalty tier badge + wallet balance chip (debounced lookup) */}
                  {isLookingUp && (
                    <p className="mt-1 text-xs text-[var(--aura-chrome-mid)] animate-pulse" data-testid="loyalty-lookup-loading">
                      Đang tra cứu thành viên...
                    </p>
                  )}
                  {!isLookingUp && loyalty && (
                    <div
                      className="mt-2 flex flex-wrap items-center gap-2"
                      data-testid="loyalty-member-badge"
                    >
                      <span
                        className={cn(
                          'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-semibold',
                          'border-[rgba(var(--aura-chrome-light),0.4)] bg-[rgba(var(--aura-chrome-light),0.12)] text-[var(--aura-chrome-bright)]'
                        )}
                      >
                        <Award className="w-3.5 h-3.5" aria-hidden="true" />
                        {loyalty.tier_vi} · {loyalty.loyalty_points.toLocaleString('vi-VN')} điểm
                      </span>
                      <span
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-semibold border-white/[0.12] bg-white/[0.04] text-[var(--aura-chrome-soft)]"
                        data-testid="loyalty-wallet-balance"
                      >
                        <CreditCard className="w-3.5 h-3.5" aria-hidden="true" />
                        Ví Aura: {loyalty.balance.toLocaleString('vi-VN')}₫
                      </span>
                      {loyalty.balance > 0 && (
                        <label
                          className="w-full mt-1 inline-flex items-center gap-2 text-xs text-[var(--aura-chrome-bright)] cursor-pointer select-none"
                          data-testid="checkout-use-cashback-toggle"
                        >
                          <input
                            type="checkbox"
                            checked={useCashback}
                            onChange={(e) => setUseCashback(e.target.checked)}
                            className="rounded border-white/20 bg-white/10 accent-[#C69C6D]"
                          />
                          <span>
                            Dùng Ví Hoàn Tiền
                            {appliedCashbackAmount > 0
                              ? ` (-${appliedCashbackAmount.toLocaleString('vi-VN')}₫)`
                              : ` (tối đa ${maxUsableCashback.toLocaleString('vi-VN')}₫)`}
                          </span>
                        </label>
                      )}
                      {loyalty.loyalty_points > 0 && (
                        <label
                          className="w-full mt-1 inline-flex items-center gap-2 text-xs text-[var(--aura-chrome-bright)] cursor-pointer select-none"
                          data-testid="checkout-redeem-points-toggle"
                        >
                          <input
                            type="checkbox"
                            checked={useLoyaltyPoints}
                            onChange={(e) => setUseLoyaltyPoints(e.target.checked)}
                            className="rounded border-white/20 bg-white/10 accent-[#C69C6D]"
                          />
                          <span>
                            Đổi Điểm Thưởng ({loyalty.loyalty_points.toLocaleString('vi-VN')} điểm)
                            {appliedRedeemPoints > 0
                              ? ` (-${appliedPointsDiscount.toLocaleString('vi-VN')}₫)`
                              : maxRedeemablePoints > 0
                                ? ` (tối đa -${(maxRedeemablePoints * 100).toLocaleString('vi-VN')}₫)`
                                : ''}
                          </span>
                        </label>
                      )}
                    </div>
                  )}
                </div>

                {orderType === 'delivery' && (
                  <div className="md:col-span-2">
                    <Field
                      label={locale?.startsWith('vi') ? 'Địa Chỉ Giao Hàng (Sa Đéc) *' : t('stitch.deliveryAddress', 'Delivery Address *')}
                      placeholder="Số nhà, tên đường, Phường 1 / Phường 2 / Tân Quy Đông..."
                      value={form.address}
                      onChange={(v) => updateField('address', v)}
                    />
                    <p className="mt-1.5 text-xs text-emerald-400/90 flex items-center gap-1.5">
                      <span>🛵</span>
                      <span>Miễn phí giao hàng nội ô Sa Đéc cho đơn từ 2 ly (Đơn 1 ly phí ship 15.000₫)</span>
                    </p>
                    {isAddressMissing && (
                      <p className="mt-1 text-xs text-red-400" data-testid="address-error">
                        {t('stitch.addressRequired', 'Vui lòng nhập địa chỉ giao hàng')}
                      </p>
                    )}
                  </div>
                )}

                {orderType === 'dine_in' && (
                  <div className="md:col-span-2">
                    <Field
                      label="Số Bàn (Bàn 1 đến 12) *"
                      placeholder="Ví dụ: Bàn 5"
                      value={form.tableNumber || ''}
                      onChange={(v) => updateField('tableNumber', v)}
                    />
                    {activeBooking && form.tableNumber && (
                      <p className="mt-1 text-xs text-[#4A7C59] flex items-center gap-1">
                        <span>✓</span> Đã tự động điền mã bàn từ yêu cầu đặt bàn của quý khách
                      </p>
                    )}
                    {isTableMissing && (
                      <p className="mt-1 text-xs text-red-400" data-testid="table-error">
                        {t('stitch.tableRequired', 'Vui lòng nhập số bàn')}
                      </p>
                    )}
                  </div>
                )}

                {orderType === 'takeaway' && (
                  <div className="md:col-span-2 p-3.5 rounded-xl bg-white/[0.04] border border-white/[0.08] text-xs text-[var(--aura-chrome-bright)]/80 flex items-center gap-2">
                    <span className="text-base">📍</span>
                    <span>Điểm lấy món: Quầy Bar AURA CAFE — 29 Nguyễn Tất Thành, TP. Sa Đéc</span>
                  </div>
                )}

                <div className="md:col-span-2">
                  <Field
                    label={locale?.startsWith('vi') ? 'Ghi Chú Đơn Hàng' : t('stitch.orderNotes', 'Order Notes')}
                    placeholder="Ví dụ: ít đá, ít đường, gọi trước khi giao..."
                    value={form.notes}
                    onChange={(v) => updateField('notes', v)}
                    multiline
                    rows={3}
                  />
                </div>

                <div className="md:col-span-2">
                  <label className="block font-body text-[14px] leading-[1.2] font-medium tracking-[0.1em] uppercase text-[var(--aura-chrome-soft)] mb-2">
                    {locale?.startsWith('vi') ? 'Mã Ưu Đãi (WELCOME giảm 10% tối đa 30.000₫ cho khách mới)' : 'Promo Code'}
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={promoInput}
                      onChange={(e) => {
                        const next = e.target.value.toUpperCase();
                        setPromoInput(next);
                        if (!next.trim() || (appliedPromoCode && next.trim() !== appliedPromoCode)) {
                          setPromoMessage(null);
                          clearPromoState();
                        }
                      }}
                      placeholder="VD: WELCOME"
                      aria-label="Mã ưu đãi"
                      data-testid="promo-code-input"
                      className="flex-1 bg-transparent border border-white/15 rounded-xl px-4 py-3 text-white font-mono text-sm uppercase focus:outline-none focus:border-[var(--aura-chrome-bright)]"
                    />
                    <button
                      type="button"
                      onClick={handleApplyPromo}
                      disabled={isValidatingPromo}
                      data-testid="apply-promo-btn"
                      className="px-5 py-3 rounded-xl border border-[rgba(var(--aura-chrome-light),0.3)] bg-white/[0.06] hover:bg-white/[0.12] text-xs font-semibold uppercase tracking-wider text-[var(--aura-chrome-bright)] transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {isValidatingPromo ? 'Đang kiểm tra...' : 'Áp dụng'}
                    </button>
                  </div>
                  {promoMessage && (
                    <p className="mt-1.5 text-xs text-emerald-400" data-testid="promo-success">
                      {promoMessage}
                    </p>
                  )}
                  {promoError && (
                    <p className="mt-1.5 text-xs text-red-400" data-testid="promo-error">
                      {promoError}
                    </p>
                  )}
                </div>
              </div>
            </section>

            <PaymentMethodSelector
              selected={paymentMethod}
              onSelect={setPaymentMethod}
              orderType={orderType}
            />
          </div>

          <OrderSummaryPanel
            summary={activeSummary}
            locale={locale}
            onUpdateQuantity={onUpdateQuantity}
            onRemoveItem={onRemoveItem}
            onClearCart={onClearCart}
          />
        </div>
      </main>

      <CheckoutFooter summary={activeSummary} locale={locale} processing={processing} displayError={displayError} />

      <div className="fixed inset-0 -z-10 pointer-events-none opacity-40" aria-hidden="true" />

      <style>{`
        .custom-scrollbar::-webkit-scrollbar { width: 4px; }
        .custom-scrollbar::-webkit-scrollbar-track { background: transparent; }
        .custom-scrollbar::-webkit-scrollbar-thumb { background: var(--aura-text-muted, #8A8E96); border-radius: 10px; }
      `}</style>
    </form>
  );
}
