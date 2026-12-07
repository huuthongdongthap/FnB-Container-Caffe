/**
 * AURA CAFE — Point of Sale Terminal (Stitch Wrapper)
 *
 * Wraps the StitchPOSNew component with business logic hooks:
 * useMenu(), useCheckout(), useProcessPayOS() and payment/checkout state.
 * Overlays success/error status banners on top of the component.
 *
 * States: loading (delegated to StitchPOSNew), error (delegated to StitchPOSNew),
 *         empty (delegated to StitchPOSNew), populated
 */
'use client';

import { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import type { POSCustomer } from '@/hooks/use-pos-customer';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useMenu } from '@/hooks/use-menu';
import { useCheckout, useProcessPayOS } from '@/hooks/use-checkout';
import { usePosCheckoutRecovery } from '@/hooks/use-pos-checkout-recovery';
import { useOfflineSync } from '@/hooks/use-offline-sync';
import { useAuthStore } from '@/hooks/stores/use-auth-store';
import { apiFetch, ApiClientError } from '@/lib/api-client';
import { isAllowedPaymentUrl } from '@/lib/safe-redirect';
import { CheckCircle2, AlertCircle, X, ExternalLink, RefreshCw, Banknote } from 'lucide-react';
import type { PaymentMethod } from '@/lib/validators';
import { brandConfig } from '@/config/brand-types';
import { StitchPOSNew } from '@/components/stitch/StitchPOSNew';
import { ShiftHandoverModal } from '@/components/admin/ShiftHandoverModal';
import { deriveShiftSlotLabel } from '@/pages/admin/staff-utils';
import { ThermalReceipt, type ThermalReceiptData } from '@/components/receipt/ThermalReceipt';
import type {
  POSNewMenuItem,
  POSNewCartItem,
  POSTableOption,
  POSActiveShift,
} from '@/components/stitch/StitchPOSNew-types';
import type { TodayResponse } from '@/hooks/stores/admin/admin-shifts-store-types';

interface CategoryApiRow {
  id: string;
  slug?: string | null;
  name: string;
  display_name_vi?: string | null;
}

interface TableApiRow {
  id: string;
  name?: string;
  code?: string;
  table_number?: number;
  status?: string;
  capacity?: number;
  seats?: number;
  zone?: string;
}

const POS_DELIVERY_PLACEHOLDER_NAMES = new Set([
  'khách tại quán',
  'khach tai quan',
  'khách tại quầy',
  'khach tai quay',
  'guest at store',
  'khách vãng lai',
  'khach vang lai',
  'khách mang đi',
  'khach mang di',
  'adminpos.customerdefaultname',
]);

function isValidPosDeliveryName(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length < 2) return false;
  const normalized = trimmed.normalize('NFC').replace(/\s+/g, ' ').toLowerCase();
  return !POS_DELIVERY_PLACEHOLDER_NAMES.has(normalized);
}

function isValidPosDeliveryPhone(raw: string): boolean {
  const cleaned = raw.trim().replace(/[\s.()-]/g, '');
  if (!/^(0|\+84)[0-9]{9,10}$/.test(cleaned)) return false;
  const digits = cleaned.replace(/\D/g, '');
  if (!digits || /^0+$/.test(digits)) return false;
  if (cleaned.startsWith('0') && /^00+/.test(cleaned)) return false;
  if (cleaned.startsWith('+84') && /^\+840+$/.test(cleaned)) return false;
  return true;
}

function sanitizePaymentUrl(rawUrl: string | undefined | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const base = typeof window !== 'undefined' ? window.location.origin : 'https://auracafe.vn';
    const parsed = new URL(rawUrl.trim(), base);
    if (!isAllowedPaymentUrl(parsed.toString(), base)) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/* ─── Main Page Component ────────────────────────────────────────────────── */
export default function AdminPOSPage() {
  const user = useAuthStore((s) => s.user);
  const sessionVersion = useAuthStore((s) => s.sessionVersion);
  return <POSSession key={`${user?.tenantId || 'default'}:${user?.id || 'anonymous'}:${sessionVersion}`} />;
}

function POSSession() {
  /* ── Data Hooks ───────────────────────────────────────────────────── */
  const {
    data: menuData,
    isLoading: menuLoading,
    isError: menuIsError,
    error: menuError,
  } = useMenu({ available: true, limit: 100 });

  const checkoutMutation = useCheckout();
  const payOSMutation = useProcessPayOS();
  const { quarantinedCount } = useOfflineSync();
  const user = useAuthStore((s) => s.user);
  const activeTenant = user?.tenantId || 'default';
  const sessionVersion = useAuthStore((s) => s.sessionVersion);
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const navigate = useNavigate();

  const { data: categoriesRes } = useQuery<{ success?: boolean; data?: CategoryApiRow[]; categories?: CategoryApiRow[] }>({
    queryKey: ['pos-categories', activeTenant, sessionVersion],
    queryFn: () => apiFetch('/api/categories', { silent: true }),
    staleTime: 60_000,
  });

  const { data: tablesRes } = useQuery<{ success?: boolean; data?: TableApiRow[]; tables?: TableApiRow[] }>({
    queryKey: ['pos-tables', activeTenant, sessionVersion],
    queryFn: () => apiFetch('/api/tables?limit=100', { silent: true }),
    staleTime: 15_000,
  });

  const { data: todayShiftsRes, refetch: refetchShifts } = useQuery<TodayResponse>({
    queryKey: ['pos-today-shifts', activeTenant, user?.id, sessionVersion],
    queryFn: () => apiFetch('/api/shifts/today', { silent: true }),
    staleTime: 15_000,
  });

  const categoryLabels = useMemo<Record<string, string>>(() => {
    const rows = Array.isArray(categoriesRes?.data)
      ? categoriesRes.data
      : Array.isArray(categoriesRes?.categories)
        ? categoriesRes.categories
        : [];
    const map: Record<string, string> = {};
    for (const row of rows) {
      const label = (row?.display_name_vi || row?.name || '').trim();
      if (!label) continue;
      if (row?.id) {
        map[row.id] = label;
      }
      if (row?.slug) {
        const slug = String(row.slug).trim();
        if (slug) {
          map[slug] = label;
          map[slug.toLowerCase()] = label;
        }
      }
    }
    return map;
  }, [categoriesRes]);

  const tables = useMemo<POSTableOption[]>(() => {
    const rows = Array.isArray(tablesRes?.data)
      ? tablesRes.data
      : Array.isArray(tablesRes?.tables)
        ? tablesRes.tables
        : [];
    return rows.map((row) => ({
      id: row.id,
      name: row.name || (row.table_number ? `Bàn ${row.table_number}` : row.code || row.id),
      code: row.code,
      status: row.status || 'Available',
      capacity: row.capacity ?? row.seats,
      zone: row.zone,
    }));
  }, [tablesRes]);

  const activeShift = useMemo<POSActiveShift | null>(() => {
    const shifts = Array.isArray(todayShiftsRes?.data) ? todayShiftsRes.data : [];
    const openShifts = shifts.filter((s) => Boolean(s.clock_in) && !s.clock_out);
    const chosen = user?.id ? openShifts.find((s) => s.staff_id === user.id) : openShifts[0];
    if (!chosen) return null;
    return {
      id: chosen.id,
      shiftName: deriveShiftSlotLabel(chosen.clock_in, chosen.shift),
      clockIn: chosen.clock_in,
      staffName: chosen.staff_name,
    };
  }, [todayShiftsRes, user?.id]);

  const canCollectCod = useMemo(() => {
    const normalizedRole = (user?.role || '').trim().toLowerCase();
    return ['owner', 'manager', 'supervisor', 'cashier', 'admin', 'waiter', 'shipper'].includes(normalizedRole);
  }, [user?.role]);

  /* ── Local State ──────────────────────────────────────────────────── */
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('payos');
  const [orderType, setOrderType] = useState<'dine_in' | 'takeaway' | 'delivery'>('takeaway');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [customer, setCustomer] = useState<POSCustomer | null>(null);
  const [useCashback, setUseCashback] = useState(false);
  const [selectedTableId, setSelectedTableId] = useState<string | undefined>(undefined);
  const [checkoutSuccess, setCheckoutSuccess] = useState(false);
  const [pendingCodOrders, setPendingCodOrders] = useState<Array<{ id: string; total: number }>>([]);
  const [cashTendered, setCashTendered] = useState('');
  const [codCollecting, setCodCollecting] = useState(false);
  const [codCollectedOrderId, setCodCollectedOrderId] = useState<string | null>(null);
  const [deliveryErrors, setDeliveryErrors] = useState<{ address?: string; name?: string; phone?: string }>({});
  const [firstInvalidField, setFirstInvalidField] = useState<'address' | 'name' | 'phone' | null>(null);
  const [invalidFocusSeq, setInvalidFocusSeq] = useState(0);
  const [shiftHandoverOpen, setShiftHandoverOpen] = useState(false);
  const [shiftModalMode, setShiftModalMode] = useState<'open' | 'close' | 'auto'>('auto');
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [paymentUrl, setPaymentUrl] = useState<string | null>(null);
  const [paymentQrPayload, setPaymentQrPayload] = useState<string | null>(null);
  const [paymentQrDataUrl, setPaymentQrDataUrl] = useState<string | null>(null);
  const [payOSModalOpen, setPayOSModalOpen] = useState(false);
  const [qrMode, setQrMode] = useState<'vietqr' | 'web'>('vietqr');
  const [qrInvalidated, setQrInvalidated] = useState(false);
  const { pending: pendingPayOSOrder, setPending: setPendingPayOSOrder, draftKey, clearDraft, beginCheckout, endCheckout } =
    usePosCheckoutRecovery(`${activeTenant}:${user?.id || 'anonymous'}`);
  const [deliveryRecipientName, setDeliveryRecipientName] = useState('');
  const [deliveryRecipientPhone, setDeliveryRecipientPhone] = useState('');
  const [isRetryingPayOS, setIsRetryingPayOS] = useState(false);
  const [isCancellingOrder, setIsCancellingOrder] = useState(false);
  const [cartResetKey, setCartResetKey] = useState(0);
  const [lastCompletedReceipt, setLastCompletedReceipt] = useState<ThermalReceiptData | null>(null);
  const [activePrintReceipt, setActivePrintReceipt] = useState<ThermalReceiptData | null>(null);
  const [isCompleting, setIsCompletingUI] = useState(false);
  const isCompletingRef = useRef(false);
  const paymentActionRef = useRef(false);
  const pendingOrderRef = useRef(pendingPayOSOrder);
  pendingOrderRef.current = pendingPayOSOrder;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const successTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setCustomer(null);
    setUseCashback(false);
    setSelectedTableId(undefined);
    setOrderType('takeaway');
    setDeliveryAddress('');
    setDeliveryRecipientName('');
    setDeliveryRecipientPhone('');
    setDeliveryErrors({});
    setFirstInvalidField(null);
    setPaymentUrl(null);
    setPaymentQrPayload(null);
    setPaymentQrDataUrl(null);
    setPayOSModalOpen(false);
    setQrInvalidated(false);
    setCheckoutError(null);
    setCheckoutSuccess(false);
    setPendingCodOrders([]);
    setCashTendered('');
    setCodCollectedOrderId(null);
    setLastCompletedReceipt(null);
    setActivePrintReceipt(null);
  }, [activeTenant, sessionVersion]);

  const handleMarkCodPaid = useCallback(async (orderId: string) => {
    if (!activeShift) {
      setCheckoutError('Vui lòng mở ca làm việc trước khi xác nhận đã thu tiền mặt.');
      return;
    }
    setCodCollecting(true);
    setCheckoutError(null);
    try {
      const res = await apiFetch<{ success?: boolean; error?: string }>(
        `/api/orders/${encodeURIComponent(orderId)}/mark-cod-paid`,
        { method: 'PATCH' },
      );
      if (res && res.success === false) {
        throw new Error(res.error || 'Không thể xác nhận đã thu tiền mặt');
      }
      setPendingCodOrders((prev) => prev.filter((item) => item.id !== orderId));
      setCodCollectedOrderId(orderId);
      setLastCompletedReceipt((prev) =>
        prev && prev.orderId === orderId ? { ...prev, paymentStatus: 'paid' } : prev,
      );
      void refetchShifts();
      setCheckoutSuccess(true);
      if (successTimerRef.current) clearTimeout(successTimerRef.current);
      successTimerRef.current = setTimeout(() => {
        setCheckoutSuccess(false);
        setCodCollectedOrderId(null);
        successTimerRef.current = null;
      }, 5000);
    } catch (err) {
      setCheckoutError(
        err instanceof Error
          ? err.message
          : 'Không thể xác nhận đã thu tiền mặt (kiểm tra ca làm việc đang mở)',
      );
    } finally {
      setCodCollecting(false);
    }
  }, [activeShift, refetchShifts]);

  const hasEmvcoQr = Boolean(paymentQrPayload && !/^https?:\/\//i.test(paymentQrPayload));

  useEffect(() => {
    const qrSource = qrMode === 'web'
      ? paymentUrl
      : (hasEmvcoQr ? paymentQrPayload : paymentUrl);
    if (!qrSource || qrInvalidated) {
      setPaymentQrDataUrl(null);
      return;
    }
    let cancelled = false;
    void QRCode.toDataURL(qrSource, { width: 360, margin: 2 })
      .then((dataUrl) => {
        if (!cancelled) setPaymentQrDataUrl(dataUrl);
      })
      .catch(() => {
        if (!cancelled) setPaymentQrDataUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [paymentQrPayload, paymentUrl, qrMode, hasEmvcoQr, qrInvalidated]);

  const finishPendingPayment = useCallback((orderId: string, paid: boolean, message?: string) => {
    if (!mountedRef.current || pendingOrderRef.current?.orderId !== orderId) return;
    pendingOrderRef.current = null;
    setPendingPayOSOrder(null);
    setPayOSModalOpen(false);
    setPaymentUrl(null);
    setPaymentQrPayload(null);
    setQrInvalidated(false);
    setCheckoutError(message || null);
    setLastCompletedReceipt((prev) => prev?.orderId === orderId
      ? { ...prev, paymentStatus: paid ? 'paid' : 'cancelled' } : prev);
    void queryClient.invalidateQueries({ queryKey: ['pos-tables'] });
    if (paid) {
      void refetchShifts();
      setCheckoutSuccess(true);
      if (successTimerRef.current) clearTimeout(successTimerRef.current);
      successTimerRef.current = setTimeout(() => {
        setCheckoutSuccess(false);
        successTimerRef.current = null;
      }, 5000);
    }
  }, [setPendingPayOSOrder, queryClient, refetchShifts]);

  const reconcilePendingPayment = useCallback(async (orderId: string) => {
    try {
      type PaymentOrder = { status?: string; payment_status?: string; paymentStatus?: string;
        payment?: { status?: string }; payments?: Array<{ status?: string }> };
      const res = await apiFetch<PaymentOrder & { order?: PaymentOrder; data?: PaymentOrder }>(
        `/api/orders/${encodeURIComponent(orderId)}`,
      );
      if (!mountedRef.current || pendingOrderRef.current?.orderId !== orderId) return;
      const order = res?.order ?? res?.data ?? res;
      const paymentStatus = String(order?.payment_status ?? order?.paymentStatus ?? '').toLowerCase();
      const status = String(order?.status ?? '').toLowerCase();
      const attempt = String(order?.payment?.status ?? order?.payments?.[0]?.status ?? '').toLowerCase();
      if (['paid', 'completed'].includes(paymentStatus)) {
        finishPendingPayment(orderId, true);
      } else if (paymentStatus === 'refunded' || ['cancelled', 'canceled', 'expired', 'failed', 'rejected', 'refunded'].includes(status)) {
        finishPendingPayment(orderId, false, 'Đơn hàng đã đóng.');
      } else if (['expired', 'cancelled', 'failed', 'refunded'].includes(attempt)) {
        setQrInvalidated(true);
        setCheckoutError('Mã QR PayOS đã hết hạn hoặc bị hủy. Vui lòng bấm "Tạo lại QR" hoặc "Hủy đơn".');
      }
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 404) {
        finishPendingPayment(orderId, false, 'Đơn hàng không còn tồn tại hoặc không thuộc phiên hiện tại.');
      }
      // Network failures retain the accepted order for retry/reconciliation.
    }
  }, [finishPendingPayment]);

  useEffect(() => {
    if (!pendingPayOSOrder?.orderId) return;
    const orderId = pendingPayOSOrder.orderId;
    let polling = false;
    let stopped = false;
    const poll = async () => {
      if (stopped || polling) return;
      polling = true;
      try { await reconcilePendingPayment(orderId); }
      finally { polling = false; }
    };
    void poll();
    const intervalId = setInterval(() => { void poll(); }, 3000);
    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') void poll();
    };
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    return () => {
      stopped = true;
      clearInterval(intervalId);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [pendingPayOSOrder?.orderId, reconcilePendingPayment]);

  useEffect(() => {
    return () => {
      if (successTimerRef.current) {
        clearTimeout(successTimerRef.current);
      }
    };
  }, []);

  /* ── Derived Menu Data for StitchPOSNew ───────────────────────────── */
  const stitchMenuItems: POSNewMenuItem[] | undefined = menuData?.items?.map(
    (item) => ({
      id: item.id,
      name: item.name,
      price: item.price,
      category: item.category,
      image: item.image_url,
    }),
  );

  /* ── Payment Handler ──────────────────────────────────────────────── */
  const handlePayment = useCallback((method: 'payos' | 'cod') => {
    setPaymentMethod(method);
  }, []);

  /* ── Checkout Handler ─────────────────────────────────────────────── */
  const handleCompleteOrder = useCallback(
    async (cart: POSNewCartItem[], total: number, tableId?: string) => {
      if (isCompletingRef.current || paymentActionRef.current) return false;

      // An accepted order must be resolved before another checkout can be created.
      if (pendingOrderRef.current) {
        setCheckoutError(
          `Đơn hàng #${pendingOrderRef.current.orderId.slice(0, 8)} đang chờ thanh toán PayOS. Vui lòng thanh toán hoặc hủy đơn hiện tại trước khi tạo đơn mới.`,
        );
        return false;
      }

      if (!beginCheckout()) {
        setCheckoutError('Đơn hàng đang được xử lý hoặc chờ thanh toán. Vui lòng đợi đối soát trước khi tạo đơn mới.');
        return false;
      }
      isCompletingRef.current = true;

      setIsCompletingUI(true);
      setCheckoutError(null);
      setCheckoutSuccess(false);
      setPaymentUrl(null);
      setPaymentQrPayload(null);
      setCodCollectedOrderId(null);

      // Use tableId from POS component if provided, else fall back to state
      const resolvedTableId = tableId ?? selectedTableId;

      try {
        const effectiveOrderType = orderType;
        if (effectiveOrderType === 'delivery') {
          const errors: { address?: string; name?: string; phone?: string } = {};
          let first: 'address' | 'name' | 'phone' | null = null;
          if (!deliveryAddress.trim()) {
            errors.address = 'Vui lòng nhập địa chỉ giao hàng.';
            first = 'address';
          }
          const candidateDeliveryName = (customer?.name || deliveryRecipientName).trim();
          if (!isValidPosDeliveryName(candidateDeliveryName)) {
            errors.name = 'Vui lòng nhập tên người nhận hợp lệ (tối thiểu 2 ký tự).';
            first = first ?? 'name';
          }
          const candidateDeliveryPhone = (customer?.phone || deliveryRecipientPhone).trim();
          if (!isValidPosDeliveryPhone(candidateDeliveryPhone)) {
            errors.phone = 'Vui lòng nhập số điện thoại người nhận hợp lệ.';
            first = first ?? 'phone';
          }
          if (Object.keys(errors).length > 0) {
            setDeliveryErrors(errors);
            setFirstInvalidField(first);
            setInvalidFocusSeq((seq) => seq + 1);
            setCheckoutError('Vui lòng kiểm tra lại các trường thông tin giao hàng.');
            return false;
          }
          setDeliveryErrors({});
          setFirstInvalidField(null);
        } else {
          setDeliveryErrors({});
          setFirstInvalidField(null);
        }
        if (effectiveOrderType === 'dine_in' && !resolvedTableId) {
          setCheckoutError('Vui lòng chọn bàn phục vụ trước khi tạo đơn.');
          return false;
        }
        const effectiveMethod: PaymentMethod = effectiveOrderType === 'delivery' ? 'payos' : paymentMethod;
        const totalQty = cart.reduce((sum, ci) => sum + ci.quantity, 0);
        const computedShippingFee = effectiveOrderType === 'delivery' && totalQty > 0 && totalQty < 2 ? 15_000 : 0;
        const subtotal = cart.reduce((acc, ci) => acc + ci.price * ci.quantity, 0);
        const serviceFee = Math.max(0, Math.round(total - subtotal - computedShippingFee));
        const rawAppliedCashback = useCashback && customer && customer.cashback_balance > 0
          ? Math.min(Math.floor(customer.cashback_balance), Math.round(total))
          : 0;
        const appliedCashback =
          effectiveMethod === 'payos' &&
          rawAppliedCashback > 0 &&
          Math.round(total) - rawAppliedCashback > 0 &&
          Math.round(total) - rawAppliedCashback < 1000
            ? Math.max(0, Math.round(total) - 1000)
            : rawAppliedCashback;
        const payableTotal = Math.max(0, Math.round(total) - appliedCashback);
        const parsedCashTendered =
          effectiveMethod === 'cod' && cashTendered.trim() !== ''
            ? Math.round(Number(cashTendered))
            : undefined;
        if (
          effectiveMethod === 'cod' &&
          parsedCashTendered !== undefined &&
          (!Number.isFinite(parsedCashTendered) || (payableTotal > 0 && parsedCashTendered < payableTotal))
        ) {
          setCheckoutError('Số tiền khách đưa nhỏ hơn tổng tiền cần thanh toán.');
          return false;
        }
        const shouldPayNowAtCounter =
          effectiveMethod === 'cod' &&
          effectiveOrderType === 'takeaway' &&
          payableTotal > 0 &&
          Boolean(activeShift);
        const defaultChannelGuestName =
          effectiveOrderType === 'takeaway'
            ? 'Khách mang đi'
            : t('adminPOS.customerDefaultName');
        const resolvedCustomerName =
          customer?.name?.trim() ||
          (effectiveOrderType === 'delivery'
            ? deliveryRecipientName.trim()
            : defaultChannelGuestName);
        const resolvedCustomerPhone =
          customer?.phone?.trim() ||
          (effectiveOrderType === 'delivery' ? deliveryRecipientPhone.trim() : '');
        const orderPayload = {
          items: cart.map((ci) => ({
            id: ci.id,
            name: ci.name,
            price: ci.price,
            quantity: ci.quantity,
          })),
          total: payableTotal,
          customer_name: resolvedCustomerName,
          customer_phone: resolvedCustomerPhone,
          customer_id: customer?.id,
          customer_email: undefined,
          customer_address:
            effectiveOrderType === 'dine_in'
              ? t('adminPOS.customerDefaultAddress')
              : effectiveOrderType === 'delivery'
                ? deliveryAddress.trim()
                : '',
          order_type: effectiveOrderType,
          payment_method: effectiveMethod,
          shipping_fee: computedShippingFee,
          service_fee: serviceFee,
          discount: 0,
          tip: 0,
          ...(shouldPayNowAtCounter ? { pay_now: true } : {}),
          ...(effectiveMethod === 'cod' && parsedCashTendered !== undefined
            ? { cash_tendered: parsedCashTendered }
            : {}),
          ...(appliedCashback > 0 ? { use_cashback: true, cashback_amount: appliedCashback } : {}),
          ...(effectiveOrderType === 'dine_in' && resolvedTableId ? { table_id: resolvedTableId } : {}),
        };
        const idempotencyKey = await draftKey(orderPayload);
        if (!mountedRef.current) return false;
        const result = await checkoutMutation.mutateAsync({ ...orderPayload, idempotency_key: idempotencyKey });
        const acceptedId = result.order_id || result.order?.id;
        if (!mountedRef.current) {
          // Persist only to the originating operator's recovery scope after a session change.
          if (result.success && acceptedId) {
            const acceptedTotal = Math.round(result.order?.total ?? result.order?.totalAmount ?? payableTotal);
            const status = String(result.order?.payment_status ?? result.data?.payment_status ?? '').toLowerCase();
            if (effectiveMethod === 'payos' && acceptedTotal > 0 && !['paid', 'completed'].includes(status)) {
              setPendingPayOSOrder({ orderId: acceptedId, total: acceptedTotal });
            } else clearDraft();
          }
          return Boolean(result.success && acceptedId);
        }

        if (result.success && acceptedId) {
          let resolvedUrl = result.payment_url || result.checkout_url;
          let resolvedQrCode: string | null = null;
          const createdOrderId = result.order_id || result.order?.id;
          const serverTotal = Math.round(result.order?.total ?? result.order?.totalAmount ?? payableTotal);
          const serverPayStatus = String(result.order?.payment_status ?? result.data?.payment_status ?? '').trim().toLowerCase();
          const settledNow = serverTotal === 0 || serverPayStatus === 'paid' || serverPayStatus === 'completed';
          const resolvedTendered = result.order?.cash_tendered ?? result.data?.cash_tendered ?? (settledNow ? parsedCashTendered : undefined);
          const resolvedChange =
            result.order?.change_due ??
            result.data?.change_due ??
            (settledNow && resolvedTendered !== undefined ? Math.max(0, resolvedTendered - serverTotal) : undefined);
          const resolvedTable = resolvedTableId
            ? tables.find((tbl) => tbl.id === resolvedTableId)
            : undefined;
          const receiptSnapshot: ThermalReceiptData = {
            orderId: createdOrderId || `POS-${Date.now().toString().slice(-6)}`,
            createdAt: new Date().toISOString(),
            customerName: resolvedCustomerName,
            customerPhone: resolvedCustomerPhone || undefined,
            customerAddress:
              effectiveOrderType === 'delivery' ? deliveryAddress.trim() || undefined : undefined,
            orderType: resolvedTableId ? 'dine_in' : effectiveOrderType,
            tableName: resolvedTable?.name,
            cashierName: user?.name || user?.email || undefined,
            items: cart.map((ci) => ({
              name: ci.name,
              quantity: ci.quantity,
              price: ci.price,
            })),
            subtotal,
            shippingFee: computedShippingFee > 0 ? computedShippingFee : undefined,
            serviceFee,
            cashbackUsed: appliedCashback,
            total: serverTotal,
            cashTendered: resolvedTendered,
            changeDue: resolvedChange,
            paymentMethod: effectiveMethod,
            paymentStatus: settledNow ? 'paid' : 'pending',
            isProForma: false,
          };
          if (createdOrderId) clearDraft();
          setLastCompletedReceipt(receiptSnapshot);
          setCashTendered('');

          if (effectiveMethod === 'payos' && !settledNow) {
            if (!createdOrderId) {
              setCheckoutError(t('adminPOS.createOrderError'));
              return false;
            }
            const pending = { orderId: createdOrderId, total: serverTotal };
            pendingOrderRef.current = pending;
            setPendingPayOSOrder(pending);
            setCartResetKey((key) => key + 1);
            setCustomer(null);
            setUseCashback(false);
            setSelectedTableId(undefined);
            setOrderType('takeaway');
            setDeliveryAddress('');
            setDeliveryRecipientName('');
            setDeliveryRecipientPhone('');
            if (!resolvedUrl) {
              try {
                const payRes = await payOSMutation.mutateAsync({
                  order_id: createdOrderId,
                  total: serverTotal,
                  cancel_url: window.location.href,
                  return_url: window.location.href,
                  description: `POS #${createdOrderId.slice(0, 8)}`,
                });
                resolvedUrl = payRes.payment_url || payRes.checkout_url || payRes.checkoutUrl || payRes.data?.checkoutUrl || payRes.data?.payment_url;
                resolvedQrCode = payRes.qrCode || payRes.qr_code || payRes.qrCodeUrl || payRes.data?.qrCode || payRes.data?.qrCodeUrl || null;
              } catch (payErr) {
                if (!mountedRef.current || pendingOrderRef.current?.orderId !== createdOrderId) return true;
                if (payErr instanceof ApiClientError && payErr.code === 'ORDER_ALREADY_PAID') {
                  finishPendingPayment(createdOrderId, true);
                  return true;
                }
                setCheckoutError(
                  payErr instanceof Error
                    ? payErr.message
                    : 'Không thể tạo mã QR PayOS. Vui lòng thử tạo lại hoặc hủy đơn.'
                );
                return true;
              }
            }
            if (!mountedRef.current || pendingOrderRef.current?.orderId !== createdOrderId) return true;
            const safeUrl = sanitizePaymentUrl(resolvedUrl);
            if (!safeUrl) {
              setCheckoutError('Không nhận được liên kết thanh toán PayOS hợp lệ. Vui lòng thử lại.');
              return true;
            }
            setPaymentQrPayload(resolvedQrCode);
            setPaymentUrl(safeUrl);
            setQrMode(resolvedQrCode ? 'vietqr' : 'web');
            setQrInvalidated(false);
            setPayOSModalOpen(true);
            if (resolvedTableId) {
              void queryClient.invalidateQueries({ queryKey: ['pos-tables'] });
            }
            return true;
          }

          setCustomer(null);
          setUseCashback(false);
          setSelectedTableId(undefined);
          setOrderType('takeaway');
          setDeliveryAddress('');
          setDeliveryRecipientName('');
          setDeliveryRecipientPhone('');
          if (resolvedTableId) {
            void queryClient.invalidateQueries({ queryKey: ['pos-tables'] });
          }
          if (settledNow) {
            void refetchShifts();
            if (createdOrderId && effectiveMethod === 'cod') {
              setCodCollectedOrderId(createdOrderId);
            }
          }
          const needsCodCollection =
            !settledNow && canCollectCod && effectiveMethod === 'cod' && Boolean(createdOrderId) && serverTotal > 0;
          if (needsCodCollection && createdOrderId) {
            setPendingCodOrders((prev) =>
              prev.some((o) => o.id === createdOrderId)
                ? prev
                : [...prev, { id: createdOrderId, total: serverTotal }],
            );
          }
          setCheckoutSuccess(true);
          if (successTimerRef.current) {
            clearTimeout(successTimerRef.current);
          }
          if (!needsCodCollection) {
            successTimerRef.current = setTimeout(() => {
              setCheckoutSuccess(false);
              setCodCollectedOrderId(null);
              successTimerRef.current = null;
            }, 5000);
          }
          return true;
        } else {
          setCheckoutError(
            result.message || t('adminPOS.createOrderError'),
          );
          return false;
        }
      } catch (err) {
        if (!mountedRef.current) return false;
        setCheckoutError(
          err instanceof Error ? err.message : t('adminPOS.createOrderError'),
        );
        return false;
      } finally {
        endCheckout();
        isCompletingRef.current = false;
        if (mountedRef.current) setIsCompletingUI(false);
      }
    },
    [paymentMethod, orderType, deliveryAddress, deliveryRecipientName, deliveryRecipientPhone, cashTendered, activeShift, refetchShifts, checkoutMutation.mutateAsync, payOSMutation.mutateAsync, customer, useCashback, selectedTableId, tables, user?.name, user?.email, canCollectCod, queryClient, t, draftKey, clearDraft, beginCheckout, endCheckout, setPendingPayOSOrder, finishPendingPayment],
  );

  const handlePrintReceipt = useCallback(
    (cartSnapshot?: { items: POSNewCartItem[]; subtotal: number; total: number }) => {
      let receiptToPrint: ThermalReceiptData | null = null;
      if (cartSnapshot && cartSnapshot.items.length > 0) {
        const resolvedTable = selectedTableId
          ? tables.find((tbl) => tbl.id === selectedTableId)
          : undefined;
        const effectiveType = selectedTableId ? 'dine_in' : orderType;
        const totalItemQuantity = cartSnapshot.items.reduce((sum, ci) => sum + ci.quantity, 0);
        const shippingFee = effectiveType === 'delivery' && totalItemQuantity > 0 && totalItemQuantity < 2 ? 15_000 : 0;
        const subtotalWithShipping = Math.max(0, Math.round(cartSnapshot.total) + shippingFee);
        const effectiveMethod = effectiveType === 'delivery' ? 'payos' : paymentMethod;
        const rawCashbackDeduction = useCashback && customer && customer.cashback_balance > 0
          ? Math.min(Math.floor(customer.cashback_balance), subtotalWithShipping)
          : 0;
        const cashbackDeduction = effectiveMethod === 'payos' && rawCashbackDeduction > 0 && subtotalWithShipping - rawCashbackDeduction > 0 && subtotalWithShipping - rawCashbackDeduction < 1000
          ? Math.max(0, subtotalWithShipping - 1000)
          : rawCashbackDeduction;
        const proFormaName =
          customer?.name?.trim() ||
          (effectiveType === 'delivery'
            ? deliveryRecipientName.trim() || undefined
            : effectiveType === 'takeaway'
              ? 'Khách mang đi'
              : t('adminPOS.customerDefaultName'));
        const proFormaPhone =
          customer?.phone?.trim() ||
          (effectiveType === 'delivery' ? deliveryRecipientPhone.trim() || undefined : undefined);
        receiptToPrint = {
          orderId: 'TAM-TINH',
          createdAt: new Date().toISOString(),
          customerName: proFormaName,
          customerPhone: proFormaPhone,
          customerAddress:
            effectiveType === 'delivery' ? deliveryAddress.trim() || undefined : undefined,
          orderType: effectiveType,
          tableName: resolvedTable?.name,
          cashierName: user?.name || user?.email || undefined,
          items: cartSnapshot.items.map((ci) => ({
            name: ci.name,
            quantity: ci.quantity,
            price: ci.price,
          })),
          subtotal: cartSnapshot.subtotal,
          shippingFee,
          cashbackUsed: cashbackDeduction,
          total: Math.max(0, subtotalWithShipping - cashbackDeduction),
          paymentMethod: effectiveMethod,
          paymentStatus: 'pending',
          isProForma: true,
        };
      } else if (lastCompletedReceipt) {
        receiptToPrint = lastCompletedReceipt;
      }

      if (!receiptToPrint) {
        setCheckoutError(
          t('adminPOS.noReceiptToPrint', {
            defaultValue: 'Chưa có đơn hàng hoặc sản phẩm trong giỏ để in hóa đơn.',
          }),
        );
        return;
      }

      setCheckoutError(null);
      setActivePrintReceipt({ ...receiptToPrint });
    },
    [selectedTableId, tables, customer, useCashback, orderType, deliveryAddress, deliveryRecipientName, deliveryRecipientPhone, user?.name, user?.email, paymentMethod, lastCompletedReceipt, t],
  );

  useEffect(() => {
    if (!activePrintReceipt) return;
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      const rafId = requestAnimationFrame(() => window.print());
      return () => cancelAnimationFrame(rafId);
    }
    return undefined;
  }, [activePrintReceipt]);

  const handleRetryPayOSLink = useCallback(async () => {
    const pending = pendingOrderRef.current;
    if (!pending || paymentActionRef.current || isCompletingRef.current) return;
    paymentActionRef.current = true;
    setIsRetryingPayOS(true);
    setCheckoutError(null);
    const isCurrent = () => mountedRef.current && pendingOrderRef.current?.orderId === pending.orderId;
    try {
      const payRes = await payOSMutation.mutateAsync({
        order_id: pending.orderId,
        total: pending.total,
        cancel_url: window.location.href,
        return_url: window.location.href,
        description: `POS #${pending.orderId.slice(0, 8)}`,
      });
      if (!isCurrent()) return;
      const resolvedUrl = payRes.payment_url || payRes.checkout_url || payRes.checkoutUrl || payRes.data?.checkoutUrl || payRes.data?.payment_url;
      const resolvedQrCode = payRes.qrCode || payRes.qr_code || payRes.qrCodeUrl || payRes.data?.qrCode || payRes.data?.qrCodeUrl || null;
      const safeUrl = sanitizePaymentUrl(resolvedUrl);
      if (!safeUrl) {
        setCheckoutError('Không nhận được liên kết thanh toán PayOS hợp lệ.');
        return;
      }
      setPaymentQrPayload(resolvedQrCode);
      setPaymentUrl(safeUrl);
      setQrMode(resolvedQrCode ? 'vietqr' : 'web');
      setQrInvalidated(false);
      setPayOSModalOpen(true);
    } catch (err) {
      if (!isCurrent()) return;
      if (err instanceof ApiClientError && err.code === 'ORDER_ALREADY_PAID') {
        finishPendingPayment(pending.orderId, true);
        return;
      }
      if (err instanceof ApiClientError && err.status === 404) {
        finishPendingPayment(pending.orderId, false, 'Đơn hàng không còn tồn tại hoặc không thuộc phiên hiện tại.');
        return;
      }
      setQrInvalidated(true);
      setCheckoutError(err instanceof Error ? err.message : 'Thử tạo lại mã QR PayOS thất bại.');
      if (err instanceof ApiClientError && err.status === 409) {
        await reconcilePendingPayment(pending.orderId);
      }
    } finally {
      paymentActionRef.current = false;
      if (mountedRef.current) setIsRetryingPayOS(false);
    }
  }, [payOSMutation.mutateAsync, finishPendingPayment, reconcilePendingPayment]);

  const handleCancelPendingOrder = useCallback(async () => {
    const pending = pendingOrderRef.current;
    if (!pending || paymentActionRef.current || isCompletingRef.current) return;
    paymentActionRef.current = true;
    setIsCancellingOrder(true);
    try {
      const response = await apiFetch<{ success?: boolean; error?: string }>(`/api/orders/${encodeURIComponent(pending.orderId)}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'cancelled' }),
      });
      if (response?.success !== true) throw new Error(response?.error || 'Máy chủ chưa xác nhận hủy đơn.');
      finishPendingPayment(pending.orderId, false);
    } catch (err) {
      if (!mountedRef.current || pendingOrderRef.current?.orderId !== pending.orderId) return;
      if (err instanceof ApiClientError && err.code === 'ORDER_ALREADY_PAID') {
        finishPendingPayment(pending.orderId, true);
        return;
      }
      if (err instanceof ApiClientError && err.status === 404) {
        finishPendingPayment(pending.orderId, false, 'Đơn hàng không còn tồn tại hoặc không thuộc phiên hiện tại.');
        return;
      }
      setCheckoutError(err instanceof Error ? err.message : 'Không thể hủy đơn hàng.');
      if (err instanceof ApiClientError && [400, 409].includes(err.status)) await reconcilePendingPayment(pending.orderId);
    } finally {
      paymentActionRef.current = false;
      if (mountedRef.current) setIsCancellingOrder(false);
    }
  }, [finishPendingPayment, reconcilePendingPayment]);

  /* ── Render ───────────────────────────────────────────────────────── */
  return (
    <div
      className="relative min-h-screen print:min-h-0"
      style={{ contain: 'layout size style', containIntrinsicSize: '100vw 100vh' }}
    >
      <ThermalReceipt receipt={activePrintReceipt} />
      <StitchPOSNew
        key={`${activeTenant}:${sessionVersion}`}
        menuItems={stitchMenuItems}
        addOns={[]}
        categoryLabels={categoryLabels}
        tables={tables}
        selectedTableId={selectedTableId}
        onSelectTable={(tableId) => {
          setSelectedTableId(tableId);
        }}
        orderType={orderType}
        onOrderTypeChange={(nextType) => {
          setOrderType(nextType);
          setDeliveryErrors({});
          setFirstInvalidField(null);
          if (nextType !== 'dine_in') {
            setSelectedTableId(undefined);
          }
          // Delivery uses the same payment method in the UI and submitted payload.
          if (nextType === 'delivery') {
            setPaymentMethod('payos');
          }
        }}
        deliveryAddress={deliveryAddress}
        onDeliveryAddressChange={(value) => {
          setDeliveryAddress(value);
          setDeliveryErrors((errors) => ({ ...errors, address: undefined }));
          setFirstInvalidField(null);
        }}
        deliveryRecipientName={deliveryRecipientName}
        onDeliveryRecipientNameChange={(value) => {
          setDeliveryRecipientName(value);
          setDeliveryErrors((errors) => ({ ...errors, name: undefined }));
          setFirstInvalidField(null);
        }}
        deliveryRecipientPhone={deliveryRecipientPhone}
        onDeliveryRecipientPhoneChange={(value) => {
          setDeliveryRecipientPhone(value);
          setDeliveryErrors((errors) => ({ ...errors, phone: undefined }));
          setFirstInvalidField(null);
        }}
        cashTendered={cashTendered}
        onCashTenderedChange={setCashTendered}
        taxRate={0}
        staffName={user?.name || user?.email || undefined}
        staffRole={user?.role || undefined}
        activeShift={activeShift}
        onShiftAction={() => {
          setShiftModalMode(activeShift ? 'close' : 'open');
          setShiftHandoverOpen(true);
        }}
        onNavigate={(path) => navigate(path)}
        paymentMethod={paymentMethod === 'cod' ? 'cod' : 'payos'}
        loading={menuLoading}
        error={
          menuIsError
            ? menuError instanceof Error
              ? menuError.message
              : 'Failed to load menu. Check server connection.'
            : null
        }
        brandName={brandConfig.brand.nameShort}
        onCompleteOrder={handleCompleteOrder}
        onPayment={handlePayment}
        customer={customer}
        onCustomerFound={(c) => { setCustomer(c); setUseCashback(false); }}
        onClearCustomer={() => { setCustomer(null); setUseCashback(false); }}
        useCashback={useCashback}
        onToggleCashback={setUseCashback}
        onOpenSchedule={() => navigate('/admin/staff?tab=shifts')}
        onPrintReceipt={handlePrintReceipt}
        onEndShift={() => {
          setShiftModalMode(activeShift ? 'close' : 'open');
          setShiftHandoverOpen(true);
        }}
        cartResetKey={cartResetKey}
        isCompleting={isCompleting}
        deliveryErrors={deliveryErrors}
        firstInvalidField={firstInvalidField}
        invalidFocusSeq={invalidFocusSeq}
      />

      <div className="print:hidden no-print">
        <ShiftHandoverModal
          isOpen={shiftHandoverOpen}
          mode={shiftModalMode}
          onClose={() => setShiftHandoverOpen(false)}
          onCompleted={() => {
            void refetchShifts();
          }}
        />
      </div>

      {/* ── Quarantined Offline Orders Alert (MD3 Strict) ──────────────── */}
      {quarantinedCount > 0 && (
        <div
          role="alert"
          data-testid="pos-quarantined-banner"
          className="fixed bottom-16 right-4 lg:right-[25rem] z-[95] flex items-center gap-3 px-4 py-3 shadow-lg rounded-[var(--md-sys-shape-corner-medium)] bg-[var(--md-sys-color-error-container)] text-[var(--md-sys-color-on-error-container)] print:hidden no-print"
        >
          <AlertCircle className="w-4 h-4 shrink-0 text-[var(--md-sys-color-primary)]" />
          <span className="m3-body-medium text-sm font-medium">
            {t('adminPOS.quarantinedOrdersAlert', {
              count: quarantinedCount,
              defaultValue: `${quarantinedCount} đơn offline cần kiểm tra thủ công`,
            })}
          </span>
        </div>
      )}

      {/* ── Success Banner & Pending COD Queue Overlay ─────────────────── */}
      {(checkoutSuccess || pendingCodOrders.length > 0) && (
        <div
          data-testid="pos-cod-queue-banner"
          className="fixed top-20 left-1/2 -translate-x-1/2 z-[100] flex flex-col gap-2 px-5 py-3 rounded-lg shadow-lg print:hidden no-print max-w-2xl"
          style={{
            backgroundColor: 'rgba(76,175,80,0.95)',
            color: '#fff',
          }}
        >
          <div className="flex flex-wrap items-center gap-3">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span className="text-sm font-medium">
              {codCollectedOrderId
                ? `Đã thu tiền mặt đơn #${codCollectedOrderId.slice(0, 8)}!`
                : pendingCodOrders.length > 1
                  ? `Có ${pendingCodOrders.length} đơn tiền mặt đang chờ thu`
                  : t('adminPOS.orderCreatedSuccess', { defaultValue: 'Tạo đơn thành công!' })}
            </span>
            {lastCompletedReceipt && (
              <button
                type="button"
                data-testid="pos-banner-print-receipt-btn"
                onClick={() => handlePrintReceipt()}
                className="inline-flex items-center gap-1 rounded-md bg-white/20 px-2.5 py-1 text-xs font-semibold text-white hover:bg-white/30 cursor-pointer"
              >
                {t('adminPOS.printReceipt', { defaultValue: 'In hóa đơn' })}
              </button>
            )}
            {pendingCodOrders.length > 0 && !activeShift && (
              <>
                <span className="text-xs text-amber-100 underline" data-testid="pos-cod-no-shift-warning">
                  Chưa mở ca — vui lòng mở ca trước khi xác nhận thu tiền mặt
                </span>
                <button
                  type="button"
                  data-testid="pos-open-shift-for-cod-btn"
                  onClick={() => {
                    setShiftModalMode('open');
                    setShiftHandoverOpen(true);
                  }}
                  className="rounded-md bg-[var(--aura-tertiary)] px-2.5 py-1 text-xs font-bold text-[var(--aura-on-tertiary)] hover:bg-[var(--aura-tertiary)]/90 cursor-pointer"
                >
                  Mở ca ngay
                </button>
              </>
            )}
          </div>
          {pendingCodOrders.length > 0 && (
            <div className="flex flex-col gap-1.5 border-t border-white/20 pt-2">
              {pendingCodOrders.map((pendingCod, idx) => (
                <div key={pendingCod.id} className="flex items-center justify-between gap-3 text-xs">
                  <span>
                    Đơn <strong>#{pendingCod.id.slice(0, 8)}</strong> ({pendingCod.total.toLocaleString('vi-VN')}₫)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      data-testid={idx === 0 ? 'pos-mark-cod-paid-btn' : `pos-mark-cod-paid-btn-${pendingCod.id}`}
                      disabled={codCollecting || !activeShift}
                      onClick={() => void handleMarkCodPaid(pendingCod.id)}
                      className="inline-flex items-center gap-1.5 rounded-md bg-white px-3 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-50 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <Banknote className="w-3.5 h-3.5" />
                      {codCollecting ? 'Đang xác nhận...' : 'Đã thu tiền mặt'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPendingCodOrders((prev) => prev.filter((item) => item.id !== pendingCod.id));
                        if (pendingCodOrders.length <= 1) setCheckoutSuccess(false);
                      }}
                      aria-label={`Dismiss COD order ${pendingCod.id}`}
                      className="rounded px-1.5 py-0.5 text-xs text-white/90 hover:bg-white/20 cursor-pointer"
                    >
                      ×
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── Minimized Pending PayOS Pill (prevents orphaned orders on close) ── */}
      {!payOSModalOpen && pendingPayOSOrder && (
        <div
          data-testid="pos-pending-payos-pill"
          className="fixed bottom-20 left-1/2 -translate-x-1/2 z-[95] flex items-center gap-3 px-4 py-2.5 rounded-full shadow-xl border border-amber-400/40 bg-[#0A1A2E]/95 text-white text-xs"
        >
          <span>
            Đơn <strong>#{pendingPayOSOrder.orderId.slice(0, 8)}</strong> đang chờ PayOS ({pendingPayOSOrder.total.toLocaleString('vi-VN')}₫)
          </span>
          <button
            type="button"
            onClick={() => {
              if (paymentUrl) {
                setPayOSModalOpen(true);
              } else {
                void handleRetryPayOSLink();
              }
            }}
            className="px-3 py-1 rounded-full bg-[var(--aura-tertiary)] text-[var(--aura-on-tertiary)] font-semibold cursor-pointer hover:brightness-105"
          >
            Mở lại QR
          </button>
          <button
            type="button"
            disabled={isRetryingPayOS || isCancellingOrder || isCompleting}
            onClick={() => void handleCancelPendingOrder()}
            className="px-2.5 py-1 rounded-full bg-red-500/25 text-red-200 font-semibold cursor-pointer hover:bg-red-500/40 disabled:opacity-50"
          >
            Hủy đơn
          </button>
        </div>
      )}

      {/* ── Error Banner Overlay (only when PayOS modal is closed to prevent backdrop overlap) ── */}
      {checkoutError && !payOSModalOpen && (
        <div
          role="alert"
          className="fixed top-20 left-1/2 -translate-x-1/2 z-[110] flex items-center gap-3 px-5 py-3 rounded-lg shadow-lg max-w-xl print:hidden no-print"
          style={{
            backgroundColor: 'rgba(220,53,69,0.95)',
            color: '#fff',
          }}
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span className="text-sm flex-1">{checkoutError}</span>
          {pendingPayOSOrder && (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={isRetryingPayOS || isCancellingOrder || isCompleting}
                onClick={() => void handleRetryPayOSLink()}
                className="px-2.5 py-1 rounded bg-white/20 hover:bg-white/30 text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {isRetryingPayOS ? 'Đang tạo...' : 'Thử tạo lại QR'}
              </button>
              <button
                type="button"
                disabled={isRetryingPayOS || isCancellingOrder || isCompleting}
                onClick={() => void handleCancelPendingOrder()}
                className="px-2.5 py-1 rounded bg-black/25 hover:bg-black/40 text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {isCancellingOrder ? 'Đang hủy...' : 'Hủy đơn'}
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={() => setCheckoutError(null)}
            className="shrink-0 ml-1 hover:opacity-80 transition-opacity cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* ── PayOS Payment Link Modal (replaces window.open) ─────────── */}
      {payOSModalOpen && paymentUrl && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/65 p-4 print:hidden no-print"
          role="dialog"
          aria-modal="true"
          aria-label="Thanh toán PayOS"
        >
          <div
            className="flex flex-col items-center gap-3 px-6 py-5 rounded-xl shadow-2xl max-w-sm w-full text-center"
            style={{ backgroundColor: 'rgba(10,26,46,0.98)', border: '1px solid rgba(201,214,223,0.3)', color: '#fff' }}
          >
            <div className="w-full flex items-center justify-between">
              <span className="text-xs font-semibold text-[#C9D6DF] uppercase tracking-wider">Thanh toán PayOS</span>
              {pendingPayOSOrder && (
                <span className="text-[11px] text-amber-300 font-medium">
                  #{pendingPayOSOrder.orderId.slice(0, 8)} • Chờ thanh toán
                </span>
              )}
            </div>

            {checkoutError && (
              <div
                role="alert"
                data-testid="pos-payos-modal-error"
                className="w-full flex items-start gap-2 rounded-lg bg-red-500/20 border border-red-400/40 px-3 py-2 text-left text-xs text-red-100"
              >
                <AlertCircle className="w-4 h-4 shrink-0 text-red-300 mt-0.5" />
                <span className="flex-1">{checkoutError}</span>
                <button
                  type="button"
                  onClick={() => setCheckoutError(null)}
                  className="shrink-0 text-red-200 hover:text-white cursor-pointer"
                  aria-label="Đóng thông báo lỗi"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {hasEmvcoQr && (
              <div className="w-full grid grid-cols-2 gap-1.5 rounded-lg bg-white/5 p-1" role="tablist" aria-label="Chế độ mã QR">
                <button
                  type="button"
                  role="tab"
                  aria-selected={qrMode === 'vietqr'}
                  data-testid="pos-qr-mode-vietqr"
                  onClick={() => setQrMode('vietqr')}
                  className={`px-2 py-1.5 rounded-md text-[11px] font-semibold cursor-pointer transition-colors ${
                    qrMode === 'vietqr' ? 'bg-[var(--aura-tertiary)] text-[var(--aura-on-tertiary)]' : 'text-[#C9D6DF] hover:text-white'
                  }`}
                >
                  VietQR (App Ngân hàng / Zalo)
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={qrMode === 'web'}
                  data-testid="pos-qr-mode-web"
                  onClick={() => setQrMode('web')}
                  className={`px-2 py-1.5 rounded-md text-[11px] font-semibold cursor-pointer transition-colors ${
                    qrMode === 'web' ? 'bg-[var(--aura-tertiary)] text-[var(--aura-on-tertiary)]' : 'text-[#C9D6DF] hover:text-white'
                  }`}
                >
                  Link thanh toán (Camera iPhone)
                </button>
              </div>
            )}

            <div className="relative rounded-lg bg-white p-3">
              {qrInvalidated ? (
                <div
                  data-testid="pos-qr-invalidated"
                  className="h-48 w-48 flex flex-col items-center justify-center gap-2 text-center text-xs text-slate-700 px-3"
                >
                  <AlertCircle className="w-7 h-7 text-red-500" />
                  <span className="font-semibold text-red-600">Mã QR không còn hiệu lực</span>
                  <span>Vui lòng bấm "Tạo lại QR" hoặc "Hủy đơn".</span>
                </div>
              ) : (
                paymentQrDataUrl && (
                  <img
                    src={paymentQrDataUrl}
                    alt={qrMode === 'web' ? 'PayOS Web Link QR Code' : 'PayOS VietQR Code'}
                    className="h-48 w-48 object-contain"
                  />
                )
              )}
            </div>

            <p className="text-[11px] text-[#C9D6DF]">
              {qrMode === 'web' || !hasEmvcoQr
                ? 'Dùng Camera iPhone hoặc trình duyệt quét để mở trang thanh toán PayOS.'
                : 'Mở App Ngân hàng hoặc Zalo để quét chuyển khoản nhanh.'}
            </p>

            {isAllowedPaymentUrl(paymentUrl) && (
              <a
                href={paymentUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2 mt-0.5 px-4 py-2 rounded-full bg-[#6B9FB8] text-white text-sm font-bold hover:opacity-90 transition-opacity"
              >
                <ExternalLink className="w-4 h-4" /> Mở trang thanh toán
              </a>
            )}
            {lastCompletedReceipt && (
              <button
                type="button"
                data-testid="pos-payos-print-receipt-btn"
                onClick={() => handlePrintReceipt()}
                className="px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-xs font-semibold text-white cursor-pointer"
              >
                {t('adminPOS.printReceipt', { defaultValue: 'In hóa đơn' })}
              </button>
            )}
            {pendingPayOSOrder && (
              <div className="flex items-center gap-2 mt-1">
                <button
                  type="button"
                  disabled={isRetryingPayOS || isCancellingOrder || isCompleting}
                  onClick={() => void handleRetryPayOSLink()}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  {isRetryingPayOS ? 'Đang tạo...' : 'Tạo lại QR'}
                </button>
                <button
                  type="button"
                  disabled={isRetryingPayOS || isCancellingOrder || isCompleting}
                  onClick={() => void handleCancelPendingOrder()}
                  className="px-3 py-1.5 rounded-full bg-red-500/20 hover:bg-red-500/35 text-xs font-semibold text-red-200 cursor-pointer disabled:opacity-50"
                >
                  {isCancellingOrder ? 'Đang hủy...' : 'Hủy đơn'}
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={() => {
                setPayOSModalOpen(false);
                setCheckoutError(null);
              }}
              className="text-xs text-[#8898A4] hover:text-white mt-1 cursor-pointer transition-colors"
            >
              Thu gọn (giữ đơn chờ)
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
