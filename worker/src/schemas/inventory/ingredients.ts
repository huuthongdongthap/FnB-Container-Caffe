import { z } from '@hono/zod-openapi';
import {
  PaginationQuerySchema,
  QueryBooleanSchema,
  PaginationMetaSchema,
  SuccessResponseSchema,
  ErrorResponseSchema,
  LocaleEnum,
  DateTimeSchema,
} from '../common';
import { IdParamsSchema } from './common';

export const IngredientTranslationSchema = z.object({
  locale: LocaleEnum,
  name: z.string().min(1).max(100).openapi({ example: 'Cà phê hạt' }),
  unit: z.string().min(1).max(20).openapi({ example: 'kg' }),
});

export const IngredientCreateSchema = z.object({
  sku: z.string().min(1).max(50).regex(/^[A-Za-z0-9-_]+$/).openapi({ example: 'COF-BEAN-001' }),
  name: z.string().min(1).max(100),
  category: z.string().min(1).max(50).optional(),
  unit: z.string().min(1).max(20),
  costPerUnit: z.number().nonnegative().openapi({ example: 45000 }),
  currentStock: z.number().finite().nonnegative().default(0),
  minStock: z.number().nonnegative().default(10),
  maxStock: z.number().nonnegative().optional(),
  isActive: z.boolean().optional(),
  locationId: z.string().min(1).optional(),
  supplierId: z.string().min(1).nullable().optional(),
  translations: z.array(IngredientTranslationSchema).max(20).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
}).openapi('IngredientCreate');

export const IngredientUpdateSchema = z.object({
  sku: z.string().min(1).max(50).regex(/^[A-Za-z0-9-_]+$/).optional(),
  name: z.string().min(1).max(100).optional(),
  category: z.string().min(1).max(50).optional(),
  unit: z.string().min(1).max(20).optional(),
  costPerUnit: z.number().nonnegative().optional(),
  currentStock: z.number().finite().nonnegative().optional(),
  current_stock: z.number().finite().nonnegative().optional(),
  minStock: z.number().nonnegative().optional(),
  maxStock: z.number().nonnegative().optional(),
  isActive: z.boolean().optional(),
  locationId: z.string().min(1).optional(),
  supplierId: z.string().min(1).nullable().optional(),
  translations: z.array(IngredientTranslationSchema).max(20).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  expectedUpdatedAt: z.string().min(1).optional(),
  expectedCurrentStock: z.number().optional(),
  expectedCostPerUnit: z.number().nonnegative().optional(),
}).openapi('IngredientUpdate');

export const IngredientResponseSchema = z.object({
  id: z.string().min(1),
  sku: z.string().nullable().optional(),
  name: z.string(),
  category: z.string().nullable().optional(),
  unit: z.string(),
  cost_per_unit: z.number().nonnegative().optional(),
  current_stock: z.number().optional(),
  min_stock: z.number().nonnegative().optional(),
  max_stock: z.number().nonnegative().nullable().optional(),
  is_active: z.union([z.boolean(), z.number()]).optional(),
  supplier_id: z.string().min(1).nullable().optional(),
  supplier_name: z.string().nullable().optional(),
  tenant_id: z.string().optional(),
  created_at: DateTimeSchema.optional(),
  updated_at: DateTimeSchema.optional(),
}).passthrough().openapi('Ingredient');

export const IngredientSummarySchema = z.object({
  totalCount: z.number().int().nonnegative(),
  lowStockCount: z.number().int().nonnegative(),
  outOfStockCount: z.number().int().nonnegative(),
  totalValuationVnd: z.number().nonnegative(),
}).openapi('IngredientSummary');

export const IngredientListResponseSchema = z.object({
  ingredients: z.array(IngredientResponseSchema),
  summary: IngredientSummarySchema.optional(),
  meta: PaginationMetaSchema,
}).openapi('IngredientListResponse');

export type IngredientTranslation = z.infer<typeof IngredientTranslationSchema>;
export type IngredientCreate = z.infer<typeof IngredientCreateSchema>;
export type IngredientUpdate = z.infer<typeof IngredientUpdateSchema>;
export type IngredientResponse = z.infer<typeof IngredientResponseSchema>;
export type IngredientListResponse = z.infer<typeof IngredientListResponseSchema>;

export const ingredientRoutes = {
  list: {
    method: 'get' as const,
    path: '/api/inventory/ingredients',
    summary: 'List ingredients with pagination and filtering',
    tags: ['Inventory'],
    security: [{ BearerAuth: [] }],
    request: {
      query: PaginationQuerySchema.extend({
        locationId: z.string().min(1).optional(),
        category: z.string().optional(),
        isActive: QueryBooleanSchema.optional(),
        lowStock: QueryBooleanSchema.optional(),
        search: z.string().optional(),
      }),
    },
    responses: {
      200: { description: 'Ingredient list', content: { 'application/json': { schema: SuccessResponseSchema(IngredientListResponseSchema) } } },
      400: { description: 'Invalid query', content: { 'application/json': { schema: ErrorResponseSchema } } },
    },
  },
  get: {
    method: 'get' as const,
    path: '/api/inventory/ingredients/{id}',
    summary: 'Get ingredient by ID',
    tags: ['Inventory'],
    security: [{ BearerAuth: [] }],
    request: { params: IdParamsSchema },
    responses: {
      200: { description: 'Ingredient details', content: { 'application/json': { schema: SuccessResponseSchema(IngredientResponseSchema) } } },
      404: { description: 'Not found', content: { 'application/json': { schema: ErrorResponseSchema } } },
    },
  },
  create: {
    method: 'post' as const,
    path: '/api/inventory/ingredients',
    summary: 'Create new ingredient',
    tags: ['Inventory'],
    security: [{ BearerAuth: [] }],
    request: { body: { content: { 'application/json': { schema: IngredientCreateSchema } } } },
    responses: {
      201: { description: 'Created', content: { 'application/json': { schema: SuccessResponseSchema(IngredientResponseSchema) } } },
      400: { description: 'Validation error', content: { 'application/json': { schema: ErrorResponseSchema } } },
      409: { description: 'SKU already exists', content: { 'application/json': { schema: ErrorResponseSchema } } },
    },
  },
  update: {
    method: 'patch' as const,
    path: '/api/inventory/ingredients/{id}',
    summary: 'Update ingredient',
    tags: ['Inventory'],
    security: [{ BearerAuth: [] }],
    request: { params: IdParamsSchema, body: { content: { 'application/json': { schema: IngredientUpdateSchema } } } },
    responses: {
      200: { description: 'Updated', content: { 'application/json': { schema: SuccessResponseSchema(IngredientResponseSchema) } } },
      404: { description: 'Not found', content: { 'application/json': { schema: ErrorResponseSchema } } },
    },
  },
  delete: {
    method: 'delete' as const,
    path: '/api/inventory/ingredients/{id}',
    summary: 'Delete ingredient',
    tags: ['Inventory'],
    security: [{ BearerAuth: [] }],
    request: { params: IdParamsSchema },
    responses: {
      200: { description: 'Deleted', content: { 'application/json': { schema: SuccessResponseSchema(z.object({ success: z.literal(true) })) } } },
      404: { description: 'Not found', content: { 'application/json': { schema: ErrorResponseSchema } } },
    },
  },
};
