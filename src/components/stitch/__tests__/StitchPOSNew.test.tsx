import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, waitFor } from '@testing-library/react';
import { useAuthStore } from '@/hooks/stores/use-auth-store';

beforeEach(() => {
  sessionStorage.clear(); localStorage.clear();
  useAuthStore.setState({ user: null, sessionVersion: 0 });
});
import { renderWithProviders, screen, fireEvent } from '@/test-utils';
import { StitchPOSNew } from '../StitchPOSNew';
import { formatPosPrice, type POSNewMenuItem, type POSNewAddOn } from '../StitchPOSNew-types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key?: string, optsOrFallback?: string | { defaultValue?: string }) => {
      const map: Record<string, string> = {
        'posNew.addOnPrefix': 'Add On Prefix',
        'posNew.addToCart': 'Add To Cart',
        'posNew.cartEmpty': 'Cart Empty',
        'posNew.cartSection': 'Cart Section',
        'posNew.category': 'Category',
        'posNew.categoryFilter': 'Category Filter',
        'posNew.closeCart': 'Close Cart',
        'posNew.cod': 'Cod',
        'posNew.completeOrder': 'Complete Order',
        'posNew.connected': 'Connected',
        'posNew.decrementQuantity': 'Decrement Quantity',
        'posNew.endShift': 'End Shift',
        'posNew.footerNav': 'Footer Nav',
        'posNew.incrementQuantity': 'Increment Quantity',
        'posNew.loadingText': 'Loading Text',
        'posNew.menuSection': 'Menu Section',
        'posNew.noItemsInCategory': 'No Items In Category',
        'posNew.noResults': 'No Results',
        'posNew.openCart': 'Open Cart',
        'posNew.openDrawer': 'Open Drawer',
        'posNew.order': 'Order',
        'posNew.orderSummary': 'Order Summary',
        'posNew.payos': 'Payos',
        'posNew.popularAddOns': 'Popular Add Ons',
        'posNew.printReceipt': 'Print Receipt',
        'posNew.reboot': 'Reboot',
        'posNew.schedule': 'Schedule',
        'posNew.searchPlaceholder': 'Search Placeholder',
        'posNew.subtotal': 'Subtotal',
        'posNew.tax': 'Tax',
        'posNew.terminalSession': 'Terminal Session',
        'posNew.terminalVersion': 'Terminal Version',
        'posNew.total': 'Total',
        'posNew.userProfile': 'User Profile',
      }
      if (map[key ?? '']) return map[key ?? ''];
      if (typeof optsOrFallback === 'string') return optsOrFallback;
      if (optsOrFallback && typeof optsOrFallback === 'object' && 'defaultValue' in optsOrFallback) return optsOrFallback.defaultValue ?? key ?? '';
      return key ?? '';
    },
  }),
}));

vi.mock('lucide-react', () => ({
  Search: () => null,
  Plus: () => null,
  Minus: () => null,
  ShoppingCart: () => null,
  CreditCard: () => null,
  Wallet: () => null,
  ArrowRight: () => null,
  Clock: () => null,
  Terminal: () => null,
  PersonStanding: () => null,
  LogOut: () => null,
  Receipt: () => null,
  Printer: () => null,
  Loader2: () => null,
  AlertCircle: () => null,
  AlertTriangle: () => null,
  Coffee: () => null,
  Home: () => null,
  LayoutDashboard: () => null,
  ClipboardList: () => null,
  ChefHat: () => null,
  UserCheck: () => null,
  X: () => null,
}));

const CUSTOM_ITEMS: POSNewMenuItem[] = [
  { id: 'p1', name: 'Custom Brew', price: 5.0, category: 'Coffee' },
];

const _CUSTOM_ADDONS: POSNewAddOn[] = [
  { id: 'pa1', name: 'Extra Shot', price: 1.5 },
];

describe('formatPosPrice', () => {
  it.each([
    [0, '0₫'],
    [500, '500₫'],
    [999, '999₫'],
    [1000, '1.000₫'],
    [35000, '35.000₫'],
    [499.5, '500₫'],
  ])('formats %s as %s in VND', (value, expected) => {
    expect(formatPosPrice(value)).toBe(expected);
  });
});

describe('StitchPOSNew', () => {
  it('renders the empty cart total in VND, not USD', () => {
    renderWithProviders(<StitchPOSNew menuItems={CUSTOM_ITEMS} />);
    expect(screen.getAllByText('0₫').length).toBeGreaterThan(0);
    expect(screen.queryByText('$0.00')).toBeNull();
  });

  it('renders add-on chip prices below 1,000 in VND, not USD', () => {
    renderWithProviders(
      <StitchPOSNew
        menuItems={CUSTOM_ITEMS}
        addOns={[
          { id: 'a-low', name: 'Syrup Pump', price: 500 },
          { id: 'a-high', name: 'Oat Milk', price: 10000 },
        ]}
      />
    );
    expect(screen.getByText('+500₫')).toBeTruthy();
    expect(screen.getByText('+10.000₫')).toBeTruthy();
    expect(screen.queryByText('+$500.00')).toBeNull();
  });
  it('renders with default menu items', () => {
    renderWithProviders(<StitchPOSNew />);
    expect(screen.getByText('Midnight Espresso')).toBeTruthy();
    expect(screen.getByText('Chrome Velvet')).toBeTruthy();
  });

  it('renders with custom menu items', () => {
    renderWithProviders(<StitchPOSNew menuItems={CUSTOM_ITEMS} />);
    expect(screen.getByText('Custom Brew')).toBeTruthy();
    expect(screen.queryByText('Midnight Espresso')).toBeNull();
  });

  it('renders search input', () => {
    renderWithProviders(<StitchPOSNew />);
    expect(screen.getByPlaceholderText('Search Placeholder')).toBeTruthy();
  });

  it('renders category filter chips', () => {
    renderWithProviders(<StitchPOSNew />);
    expect(screen.getByText('Coffee')).toBeTruthy();
    expect(screen.getByText('Tea')).toBeTruthy();
  });

  it('shows empty cart state initially', () => {
    renderWithProviders(<StitchPOSNew />);
    expect(screen.getByText('Cart Empty')).toBeTruthy();
  });

  it('shows loading state', () => {
    renderWithProviders(<StitchPOSNew loading />);
    expect(screen.getByText('Loading Text')).toBeTruthy();
  });

  it('shows error state', () => {
    renderWithProviders(<StitchPOSNew error="Connection failed" />);
    expect(screen.getByText('Connection failed')).toBeTruthy();
  });

  it('adds items to cart when clicked', () => {
    renderWithProviders(<StitchPOSNew />);
    const espressoCard = screen.getByText('Midnight Espresso').closest('[data-glass]');
    if (espressoCard) {
      fireEvent.click(espressoCard);
      expect(screen.getByText('1')).toBeTruthy();
    }
  });

  it('renders brand name', () => {
    renderWithProviders(<StitchPOSNew brandName="MY POS" />);
    expect(screen.getByText('MY POS')).toBeTruthy();
  });

  it('calls onCompleteOrder when complete order button is clicked', () => {
    const onCompleteOrder = vi.fn();
    renderWithProviders(<StitchPOSNew onCompleteOrder={onCompleteOrder} />);
    // Find and click the add-to-cart button (aria-label based)
    const addBtns = screen.getAllByRole('button', { name: /Add to Cart/i });
    expect(addBtns.length).toBeGreaterThan(0);
    fireEvent.click(addBtns[0]!);
    // Now the complete order button should be enabled
    const completeBtn = screen.getByText('Complete Order');
    expect(completeBtn).not.toBeDisabled();
    fireEvent.click(completeBtn);
    expect(onCompleteOrder).toHaveBeenCalled();
  });

  it('shows loading state beside Complete Order button while creating order', () => {
    renderWithProviders(<StitchPOSNew menuItems={CUSTOM_ITEMS} isCompleting />);
    const completeBtn = screen.getByTestId('pos-complete-order-btn');
    expect(completeBtn).toBeDisabled();
    expect(completeBtn.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByText(/Đang tạo đơn/i)).toBeInTheDocument();
  });

  it('blocks duplicate submission while Complete Order is in flight', () => {
    const onCompleteOrder = vi.fn().mockResolvedValue(undefined);
    renderWithProviders(<StitchPOSNew menuItems={CUSTOM_ITEMS} onCompleteOrder={onCompleteOrder} isCompleting />);
    const completeBtn = screen.getByTestId('pos-complete-order-btn');
    expect(completeBtn).toBeDisabled();
    fireEvent.click(completeBtn);
    expect(onCompleteOrder).not.toHaveBeenCalled();
  });

  it('renders table and guest labels', () => {
    renderWithProviders(<StitchPOSNew tableLabel="T-5" guestLabel="VIP" />);
    expect(screen.getByText('T-5')).toBeTruthy();
    expect(screen.getByText(/VIP/)).toBeTruthy();
  });

  it('maps cat_* category IDs to Vietnamese labels without fake English tabs and uses shrink-0', () => {
    const d1Items: POSNewMenuItem[] = [
      { id: 'tc001', name: 'Cà phê sữa đá', price: 25000, category: 'cat_trad_coffee' },
      { id: 'fp001', name: 'Matcha đá xay', price: 38000, category: 'cat_frappuccino' },
    ];
    renderWithProviders(
      <StitchPOSNew
        menuItems={d1Items}
        categoryLabels={{ cat_trad_coffee: 'Cà Phê Truyền Thống', cat_frappuccino: 'Đá Xay' }}
      />
    );
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((el) => el.textContent)).toEqual(['Tất cả', 'Cà Phê Truyền Thống', 'Đá Xay']);
    expect(tabs[0]?.className).toContain('shrink-0');
    expect(screen.queryByText('Pastries')).toBeNull();
    expect(screen.queryByText('Brunch')).toBeNull();
  });

  it('displays real staff name and shift status badge without hardcoded Julian R.', () => {
    const onShiftAction = vi.fn();
    renderWithProviders(
      <StitchPOSNew
        menuItems={CUSTOM_ITEMS}
        staffName="Nguyễn Minh"
        activeShift={{ id: 'sh_1', shiftName: 'Ca sáng', clockIn: '2026-11-23T06:00:00+07:00' }}
        onShiftAction={onShiftAction}
      />
    );
    expect(screen.queryByText('Julian R.')).toBeNull();
    expect(screen.getByText('Nguyễn Minh')).toBeTruthy();
    const shiftBadge = screen.getByTestId('pos-shift-badge');
    expect(shiftBadge.textContent).toContain('Ca sáng');
    expect(shiftBadge.textContent).toContain('Đang mở');
    fireEvent.click(shiftBadge);
    expect(onShiftAction).toHaveBeenCalledTimes(1);
  });

  it('renders open-shift prompt when no active shift exists', () => {
    renderWithProviders(<StitchPOSNew menuItems={CUSTOM_ITEMS} activeShift={null} />);
    const shiftBadge = screen.getByTestId('pos-shift-badge');
    expect(shiftBadge.textContent).toContain('Chưa mở ca');
  });

  it('allows selecting a real table and passes selectedTableId to onCompleteOrder with 0% default tax', () => {
    const onSelectTable = vi.fn();
    const onCompleteOrder = vi.fn();
    renderWithProviders(
      <StitchPOSNew
        menuItems={[{ id: 'tc001', name: 'Cà phê sữa', price: 25000, category: 'cat_trad_coffee' }]}
        tables={[
          { id: 't01', name: 'Bàn 1', status: 'Available', capacity: 4 },
          { id: 't02', name: 'Bàn 2', status: 'Occupied', capacity: 2 },
        ]}
        selectedTableId="t01"
        onSelectTable={onSelectTable}
        onCompleteOrder={onCompleteOrder}
      />
    );
    const selector = screen.getByTestId('pos-table-selector') as HTMLSelectElement;
    expect(selector.value).toBe('t01');
    fireEvent.change(selector, { target: { value: 't02' } });
    expect(onSelectTable).toHaveBeenCalledWith('t02');

    // Add item and complete order — total must be 25000 (0% default tax, no 5% hidden fee)
    fireEvent.click(screen.getByText('Cà phê sữa'));
    fireEvent.click(screen.getByText('Complete Order'));
    expect(onCompleteOrder).toHaveBeenCalledWith(
      [{ id: 'tc001', name: 'Cà phê sữa', price: 25000, quantity: 1 }],
      25000,
      't01'
    );
    // No fake English add-ons by default and no dead Open Drawer button
    expect(screen.queryByText('Oat Milk')).toBeNull();
    expect(screen.queryByLabelText('Open Drawer')).toBeNull();
  });

  it('provides 1-tap navigation buttons in POSHeader', () => {
    const onNavigate = vi.fn();
    renderWithProviders(<StitchPOSNew menuItems={CUSTOM_ITEMS} onNavigate={onNavigate} />);
    fireEvent.click(screen.getByLabelText('Quản trị'));
    expect(onNavigate).toHaveBeenCalledWith('/admin');
    fireEvent.click(screen.getByLabelText('Đơn hàng'));
    expect(onNavigate).toHaveBeenCalledWith('/admin/orders');
    fireEvent.click(screen.getByLabelText('KDS'));
    expect(onNavigate).toHaveBeenCalledWith('/kds');
    fireEvent.click(screen.getByLabelText('Trang chủ'));
    expect(onNavigate).toHaveBeenCalledWith('/');
  });

  it('renders channel switcher inline inside MenuSection and shows delivery address input for delivery', () => {
    const onOrderTypeChange = vi.fn();
    const onDeliveryAddressChange = vi.fn();
    const { rerender } = renderWithProviders(
      <StitchPOSNew
        menuItems={CUSTOM_ITEMS}
        orderType="dine_in"
        onOrderTypeChange={onOrderTypeChange}
        deliveryAddress=""
        onDeliveryAddressChange={onDeliveryAddressChange}
      />
    );

    const switcher = screen.getByTestId('pos-channel-switcher');
    expect(switcher.className).not.toContain('fixed');
    const menuSection = screen.getByLabelText('Menu Section');
    expect(menuSection.contains(switcher)).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Mang đi' }));
    expect(onOrderTypeChange).toHaveBeenCalledWith('takeaway');

    fireEvent.click(screen.getByRole('button', { name: 'Giao hàng' }));
    expect(onOrderTypeChange).toHaveBeenCalledWith('delivery');

    rerender(
      <StitchPOSNew
        menuItems={CUSTOM_ITEMS}
        orderType="delivery"
        onOrderTypeChange={onOrderTypeChange}
        deliveryAddress=""
        onDeliveryAddressChange={onDeliveryAddressChange}
      />
    );

    const addressInput = screen.getByTestId('pos-delivery-address-input');
    fireEvent.change(addressInput, { target: { value: '29 Nguyễn Tất Thành' } });
    expect(onDeliveryAddressChange).toHaveBeenCalledWith('29 Nguyễn Tất Thành');
  });

  it('bounds main viewport above an opaque POSFooter and keeps Print Receipt and End Shift unobstructed', () => {
    renderWithProviders(
      <StitchPOSNew
        menuItems={CUSTOM_ITEMS}
        onPrintReceipt={vi.fn()}
        onEndShift={vi.fn()}
      />
    );

    const mainEl = screen.getByRole('main');
    expect(mainEl.className).toContain('pb-14');
    expect(mainEl.className).toContain('overflow-hidden');

    const footer = screen.getByTestId('pos-footer');
    expect(footer.className).toContain('bg-[var(--aura-surface-container-low)]/95');
    expect(footer.className).not.toContain('rgba(var(--aura-');

    const printBtn = screen.getByLabelText('Print Receipt');
    const endShiftBtn = screen.getByLabelText('End Shift');
    expect(footer.contains(printBtn)).toBe(true);
    expect(footer.contains(endShiftBtn)).toBe(true);
    expect(endShiftBtn.className).toContain('bg-[var(--aura-tertiary)]');
  });

  const deliveryCallbacks = {
    onDeliveryAddressChange: vi.fn(),
    onDeliveryRecipientNameChange: vi.fn(),
    onDeliveryRecipientPhoneChange: vi.fn(),
  };

  it('displays inline delivery address error and marks input aria-invalid', () => {
    renderWithProviders(
      <StitchPOSNew
        menuItems={CUSTOM_ITEMS}
        orderType="delivery"
        {...deliveryCallbacks}
        deliveryErrors={{ address: 'Vui lòng nhập địa chỉ giao hàng.' }}
        firstInvalidField="address"
      />
    );

    const addressInput = screen.getByTestId('pos-delivery-address-input');
    expect(addressInput).toHaveAttribute('aria-invalid', 'true');
    expect(addressInput).toHaveFocus();
    expect(addressInput).toHaveAccessibleDescription('Vui lòng nhập địa chỉ giao hàng.');
    expect(screen.getByText('Vui lòng nhập địa chỉ giao hàng.')).toBeInTheDocument();
  });

  it('displays inline recipient name error and phone error together', () => {
    renderWithProviders(
      <StitchPOSNew
        menuItems={CUSTOM_ITEMS}
        orderType="delivery"
        {...deliveryCallbacks}
        deliveryErrors={{
          name: 'Vui lòng nhập tên người nhận hợp lệ (tối thiểu 2 ký tự).',
          phone: 'Vui lòng nhập số điện thoại người nhận hợp lệ.',
        }}
        firstInvalidField="name"
      />
    );

    expect(screen.getByText('Vui lòng nhập tên người nhận hợp lệ (tối thiểu 2 ký tự).')).toBeInTheDocument();
    expect(screen.getByText('Vui lòng nhập số điện thoại người nhận hợp lệ.')).toBeInTheDocument();
    const nameInput = screen.getByTestId('pos-delivery-recipient-name');
    expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    expect(nameInput).toHaveFocus();
    expect(nameInput).toHaveAccessibleDescription('Vui lòng nhập tên người nhận hợp lệ (tối thiểu 2 ký tự).');
    const phoneInput = screen.getByTestId('pos-delivery-recipient-phone');
    expect(phoneInput).toHaveAttribute('aria-invalid', 'true');
  });

  it('hides delivery fields when order type is not delivery', () => {
    renderWithProviders(
      <StitchPOSNew menuItems={CUSTOM_ITEMS} orderType="dine_in" {...deliveryCallbacks} />
    );

    expect(screen.queryByTestId('pos-delivery-address-input')).toBeNull();
    expect(screen.queryByTestId('pos-delivery-recipient-name')).toBeNull();
    expect(screen.queryByTestId('pos-delivery-recipient-phone')).toBeNull();
  });

  it('locks double submission and cart mutations synchronously until completion', async () => {
    let resolve!: (value: boolean) => void;
    const onCompleteOrder = vi.fn(() => new Promise<boolean>((done) => { resolve = done; }));
    renderWithProviders(<StitchPOSNew menuItems={CUSTOM_ITEMS} onCompleteOrder={onCompleteOrder} />);
    const add = screen.getByRole('button', { name: /Add to Cart/i });
    fireEvent.click(add);
    const complete = screen.getByTestId('pos-complete-order-btn');
    fireEvent.click(complete); fireEvent.click(complete);
    fireEvent.click(add);
    fireEvent.click(screen.getByLabelText('Increment Quantity Custom Brew'));
    fireEvent.click(screen.getByLabelText('Decrement Quantity Custom Brew'));
    expect(onCompleteOrder).toHaveBeenCalledTimes(1);
    expect(screen.getByText('1 × 5₫')).toBeInTheDocument();
    await act(async () => resolve(false));
    expect(screen.getByText('1 × 5₫')).toBeInTheDocument();
    expect(complete).not.toBeDisabled();
  });

  it.each(['false', 'rejection'])('retains cart after completion returns %s', async (outcome) => {
    const onCompleteOrder = outcome === 'false' ? vi.fn().mockResolvedValue(false) : vi.fn().mockRejectedValue(new Error('Offline'));
    renderWithProviders(<StitchPOSNew menuItems={CUSTOM_ITEMS} onCompleteOrder={onCompleteOrder} />);
    fireEvent.click(screen.getByRole('button', { name: /Add to Cart/i }));
    fireEvent.click(screen.getByTestId('pos-complete-order-btn'));
    await waitFor(() => expect(screen.getByTestId('pos-complete-order-btn')).not.toBeDisabled());
    expect(screen.getByText('1 × 5₫')).toBeInTheDocument();
  });

  it('refocuses the same invalid delivery field on each invalidFocusSeq', () => {
    const props = { menuItems: CUSTOM_ITEMS, orderType: 'delivery' as const, ...deliveryCallbacks,
      deliveryErrors: { address: 'Required address' }, firstInvalidField: 'address' as const };
    const { rerender } = renderWithProviders(<StitchPOSNew {...props} invalidFocusSeq={1} />);
    const address = screen.getByTestId('pos-delivery-address-input');
    expect(address).toHaveFocus();
    screen.getByPlaceholderText('Search Placeholder').focus();
    expect(address).not.toHaveFocus();
    rerender(<StitchPOSNew {...props} invalidFocusSeq={2} />);
    expect(address).toHaveFocus();
  });

  it('shows delivery fields when order type is delivery', () => {
    renderWithProviders(
      <StitchPOSNew menuItems={CUSTOM_ITEMS} orderType="delivery" {...deliveryCallbacks} />
    );

    expect(screen.getByTestId('pos-delivery-address-input')).toBeInTheDocument();
    expect(screen.getByTestId('pos-delivery-recipient-name')).toBeInTheDocument();
    expect(screen.getByTestId('pos-delivery-recipient-phone')).toBeInTheDocument();
  });
});
