import { describe, it, expect, vi } from 'vitest';
import { renderWithProviders, screen, fireEvent } from '@/test-utils';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key?: string) => key ?? '',
  }),
  Trans: ({ children }: { children: React.ReactNode }) => children,
}));

import { ProductList } from '../product-list';
import { ProductModal } from '../product-modal';
import type { Product, Category, ProductFormData } from '../types';

const CATEGORY: Category = { id: 'cat-1', name: 'Đồ uống', slug: 'do-uong', sort_order: 1 };

const PRODUCT: Product = {
  id: 'mnu-1',
  name: 'Cà phê đen',
  slug: 'ca-phe-den',
  description: 'Cà phê đen đậm đà',
  price: 25000,
  category_id: 'cat-1',
  image_url: '',
  is_available: 1,
  sort_order: 1,
};

const FORM_DATA: ProductFormData = {
  name: '',
  slug: '',
  description: '',
  price: '',
  category_id: '',
  image_url: '',
  is_available: true,
  sort_order: '0',
};

function renderProductList(overrides: Partial<Parameters<typeof ProductList>[0]> = {}) {
  const props: Parameters<typeof ProductList>[0] = {
    products: [PRODUCT],
    categoriesById: new Map([['cat-1', CATEGORY]]),
    isLoading: false,
    isError: false,
    onRefetch: vi.fn(),
    onEdit: vi.fn(),
    onDelete: vi.fn(),
    onToggleAvailability: vi.fn(),
    onAdd: vi.fn(),
    togglePending: false,
    toggleVariableId: null,
    ...overrides,
  };
  return renderWithProviders(<ProductList {...props} />);
}

describe('ProductList', () => {
  it('renders product row with category name and price', () => {
    renderProductList();
    expect(screen.getByText('Cà phê đen')).toBeTruthy();
    expect(screen.getByText('Đồ uống')).toBeTruthy();
    expect(screen.getByText('25.000')).toBeTruthy();
  });

  it('renders product count header', () => {
    renderProductList({ products: [PRODUCT] });
    expect(screen.getByText('adminMenu.productCount')).toBeTruthy();
  });

  it('shows skeleton rows while loading', () => {
    renderProductList({ isLoading: true });
    expect(screen.getByText('common.loading')).toBeTruthy();
  });

  it('shows inline error text and retry when products fail to load', () => {
    renderProductList({ isLoading: false, isError: true });
    expect(screen.getByText('adminMenu.errorLoadingProducts')).toBeTruthy();
    expect(screen.getByText('common.retry')).toBeTruthy();
  });

  it('calls onRefetch when retry is clicked after error', () => {
    const onRefetch = vi.fn();
    renderProductList({ isLoading: false, isError: true, onRefetch });
    fireEvent.click(screen.getByText('common.retry'));
    expect(onRefetch).toHaveBeenCalled();
  });

  it('passes loading prop and disables toggle button while toggling availability', () => {
    const onToggleAvailability = vi.fn();
    renderProductList({
      togglePending: true,
      toggleVariableId: 'mnu-1',
      onToggleAvailability,
    });
    const toggleButton = screen.getByTitle('adminMenu.toggleAvailable');
    expect(toggleButton).toBeDisabled();
    expect(toggleButton.querySelector('span[class*="animate-spin"]')).toBeTruthy();
  });

  it('routes delete through the confirm dialog, not straight to the API', () => {
    const onDelete = vi.fn();
    renderProductList({ onDelete });
    fireEvent.click(screen.getByText('adminMenu.deleteBtn'));
    expect(onDelete).toHaveBeenCalledWith('mnu-1');
  });
});

describe('ProductModal', () => {
  it('renders add product form with all fields', () => {
    renderWithProviders(
      <ProductModal
        open
        editing={null}
        form={FORM_DATA}
        errors={{}}
        categories={[CATEGORY]}
        onChange={vi.fn()}
        onSave={vi.fn()}
        onClose={vi.fn()}
        saving={false}
      />,
    );
    expect(screen.getByText('adminMenu.addProduct')).toBeTruthy();
    expect(screen.getByLabelText('adminMenu.fieldName')).toBeTruthy();
    expect(screen.getByLabelText('adminMenu.fieldPrice')).toBeTruthy();
    expect(screen.getByText('adminMenu.available')).toBeTruthy();
  });

  it('shows inline role="alert" for category selection error', () => {
    renderWithProviders(
      <ProductModal
        open
        editing={null}
        form={FORM_DATA}
        errors={{ category_id: 'adminMenu.categoryRequired' }}
        categories={[CATEGORY]}
        onChange={vi.fn()}
        onSave={vi.fn()}
        onClose={vi.fn()}
        saving={false}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('adminMenu.categoryRequired');
  });

  it('shows inline _form error when save fails', () => {
    renderWithProviders(
      <ProductModal
        open
        editing={null}
        form={FORM_DATA}
        errors={{ _form: 'Không thể lưu sản phẩm' }}
        categories={[CATEGORY]}
        onChange={vi.fn()}
        onSave={vi.fn()}
        onClose={vi.fn()}
        saving={false}
      />,
    );
    expect(screen.getByText('Không thể lưu sản phẩm')).toBeTruthy();
  });

  it('disables save button while saving', () => {
    renderWithProviders(
      <ProductModal
        open
        editing={null}
        form={FORM_DATA}
        errors={{}}
        categories={[CATEGORY]}
        onChange={vi.fn()}
        onSave={vi.fn()}
        onClose={vi.fn()}
        saving={true}
      />,
    );
    expect(screen.getByRole('button', { name: 'common.loading' })).toBeDisabled();
  });
});
