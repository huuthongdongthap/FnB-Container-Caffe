/**
 * Admin Menu contract — /api/menu/* (Menu Management screen)
 *
 * Lossless binding for src/pages/admin/ManageMenu.tsx per ROUTE_SCREEN_MAP.json
 * entry /admin/manage-menu (archetype A01, experience_type admin_control_plane).
 *
 * Concurrency: all mutating endpoints require the If-Match header.
 * Optimistic UI: forbidden (menu mutations are MEDIUM risk, irreversible for delete).
 */

export interface MenuItem {
  id: string;            // prefix: mnu_
  name: string;
  slug: string;
  description: string;
  price: number;         // VND
  category_id: string;   // prefix: cat_
  image_url: string;
  is_available: number;  // 0 | 1
  sort_order: number;
}

export interface MenuItemFormData {
  name: string;
  slug: string;
  description: string;
  price: string;
  category_id: string;
  image_url: string;
  is_available: boolean;
  sort_order: string;
}

export interface Category {
  id: string;            // prefix: cat_
  name: string;
  slug: string;
  sort_order: number;
}

export interface CategoryFormData {
  name: string;
  slug: string;
  sort_order: string;
}

export interface ModifierGroup {
  id: string;            // prefix: mod_
  name: string;
  type: 'single' | 'multiple';
  required: number;      // 0 | 1
  sort_order: number;
  is_active: number;     // 0 | 1
}

export interface ModifierChoice {
  id: string;            // prefix: mod_
  group_id: string;
  name: string;
  price_delta: number;   // integer VND, signed
  sort_order: number;
  is_available: number;  // 0 | 1
}

export interface ModifierChoiceFormData {
  name: string;
  price_delta: string;
}

export interface HappyHourWindowAdmin {
  id: string;
  name: string;
  day_of_week: number;   // 0 = CN, 1 = T2, ...
  start_time: string;    // HH:MM (ICT)
  end_time: string;      // HH:MM (ICT)
  discount_rate: number; // 0..1 fraction
  apply_to: 'all' | 'category' | 'product';
  apply_ids: string | null;
  priority: number;
  active: number;        // 0 | 1
}

export interface HappyHourFormData {
  name: string;
  day_of_week: string;
  start_time: string;
  end_time: string;
  discount_percent: string;
  apply_to: 'all' | 'category' | 'product';
  apply_ids: string;
  priority: string;
  active: boolean;
}

/* ── Endpoints ───────────────────────────────────────────────────────── */

export const menuEndpoints = {
  // Menu items
  listItems: 'GET /api/products',
  createItem: 'POST /api/products',
  updateItem: 'PUT /api/products/:id',
  deleteItem: 'DELETE /api/products/:id',
  toggleItemAvailability: 'PUT /api/products/:id',

  // Categories
  listCategories: 'GET /api/categories',
  createCategory: 'POST /api/categories',
  updateCategory: 'PUT /api/categories/:id',
  deleteCategory: 'DELETE /api/categories/:id',

  // Modifier groups
  listGroups: 'GET /api/menu-modifiers/groups',
  createGroup: 'POST /api/menu-modifiers/groups',
  deleteGroup: 'DELETE /api/menu-modifiers/groups/:id',

  // Modifier choices (per group)
  listChoices: 'GET /api/menu-modifiers/groups/:groupId/choices',
  createChoice: 'POST /api/menu-modifiers/groups/:groupId/choices',
  updateChoice: 'PATCH /api/menu-modifiers/groups/:groupId/choices/:choiceId',
  deleteChoice: 'DELETE /api/menu-modifiers/groups/:groupId/choices/:choiceId',

  // Product ↔ group links
  listProductLinks: 'GET /api/menu-modifiers/product-groups/:productId',
  toggleLink: 'POST /api/menu-modifiers/product-groups/:productId/link',

  // Happy hour windows
  listHappyHour: 'GET /api/menu-modifiers/happy-hour',
  createHappyHour: 'POST /api/menu-modifiers/happy-hour',
  updateHappyHour: 'PATCH /api/menu-modifiers/happy-hour/:id',
  deleteHappyHour: 'DELETE /api/menu-modifiers/happy-hour/:id',
  toggleHappyHour: 'PATCH /api/menu-modifiers/happy-hour/:id',
} as const;

/* ── Concurrency ─────────────────────────────────────────────────────── */

export const CONCURRENCY_HEADER = 'If-Match';

/* ── Optimistic UI policy ────────────────────────────────────────────── */

export const OPTIMISTIC_UI_FORBIDDEN_FOR = [
  'create_menu_item',
  'update_menu_item',
  'delete_menu_item',
  'update_menu_item_availability',
  'create_modifier_group',
  'delete_modifier_group',
  'create_modifier_choice',
  'update_modifier_choice',
  'delete_modifier_choice',
  'create_happy_hour',
  'update_happy_hour',
  'delete_happy_hour',
  'toggle_happy_hour',
] as const;
