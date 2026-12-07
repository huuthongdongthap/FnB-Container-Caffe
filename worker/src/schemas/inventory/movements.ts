import { z } from '@hono/zod-openapi';
import {
  PaginationQuerySchema,
  PaginationMetaSchema,
  SuccessResponseSchema,
  ErrorResponseSchema,
  DateTimeSchema,
  ReferenceSchema,
} from '../common';

export const StockMovementRefTypeEnum = z.enum([
  'purchase',
  'sale',
  'adjustment',
  'transfer',
  'waste',
  'production',
  'order',
  'purchase_order',
  'manual',
  'audit',
]);

export const StockMovementSchema = z.object({
  id: z.string().min(1),
  ingredient_id: z.string().min(1).optional(),
  ingredientId: z.string().min(1).optional(),
  ingredient: ReferenceSchema.nullable().optional(),
  type: z.enum(['in', 'out', 'adjustment', 'adjust', 'waste', 'transfer', 'purchase_receipt', 'consumption', 'usage']),
  quantity: z.number(),
  unit_cost: z.number().nonnegative().nullable().optional(),
  unitCost: z.number().nonnegative().nullable().optional(),
  reference_id: z.string().min(1).nullable().optional(),
  referenceId: z.string().min(1).nullable().optional(),
  reference_type: StockMovementRefTypeEnum.nullable().optional(),
  referenceType: StockMovementRefTypeEnum.nullable().optional(),
  notes: z.string().max(500).nullable().optional(),
  created_by: z.string().min(1).nullable().optional(),
  performedBy: z.string().min(1).nullable().optional(),
  created_at: DateTimeSchema.optional(),
  createdAt: DateTimeSchema.optional(),
}).passthrough().openapi('StockMovement');

export const StockMovementCreateSchema = z.object({
  ingredientId: z.string().min(1).optional(),
  ingredient_id: z.string().min(1).optional(),
  type: z.enum(['in', 'out', 'adjustment', 'adjust', 'waste', 'transfer', 'purchase_receipt', 'consumption', 'usage']),
  quantity: z.number().finite().refine((val) => val !== 0, { message: 'quantity must be non-zero' }).optional(),
  targetStock: z.number().finite().nonnegative().optional(),
  target_stock: z.number().finite().nonnegative().optional(),
  expectedStock: z.number().finite().optional(),
  expected_stock: z.number().finite().optional(),
  expectedUpdatedAt: z.string().min(1).optional(),
  expected_updated_at: z.string().min(1).optional(),
  unitCost: z.number().nonnegative().optional(),
  unit_cost: z.number().nonnegative().optional(),
  referenceId: z.string().min(1).optional(),
  reference_id: z.string().min(1).optional(),
  referenceType: StockMovementRefTypeEnum.optional(),
  reference_type: StockMovementRefTypeEnum.optional(),
  notes: z.string().max(500).optional(),
}).refine((d) => Boolean((d.ingredientId && d.ingredientId.trim()) || (d.ingredient_id && d.ingredient_id.trim())), {
  message: 'ingredientId is required',
  path: ['ingredientId'],
}).refine(
  (d) =>
    d.quantity !== undefined ||
    ((d.type === 'adjustment' || d.type === 'adjust') &&
      (d.targetStock !== undefined || d.target_stock !== undefined)),
  {
    message: 'quantity or targetStock (for adjustment) is required',
    path: ['quantity'],
  }
).openapi('StockMovementCreate');

export const StockMovementListResponseSchema = z.object({
  movements: z.array(StockMovementSchema),
  meta: PaginationMetaSchema,
}).openapi('StockMovementListResponse');

export type StockMovement = z.infer<typeof StockMovementSchema>;
export type StockMovementCreate = z.infer<typeof StockMovementCreateSchema>;
export type StockMovementListResponse = z.infer<typeof StockMovementListResponseSchema>;

export const movementRoutes = {
  list: {
    method: 'get' as const,
    path: '/api/inventory/movements',
    summary: 'List stock movements',
    tags: ['Inventory'],
    security: [{ BearerAuth: [] }],
    request: {
      query: PaginationQuerySchema.extend({
        ingredientId: z.string().min(1).optional(),
        ingredient_id: z.string().min(1).optional(),
        type: z.enum(['in', 'out', 'adjustment', 'adjust', 'waste', 'transfer', 'purchase_receipt', 'consumption', 'usage']).optional(),
        dateFrom: z.string().date().optional(),
        date_from: z.string().date().optional(),
        dateTo: z.string().date().optional(),
        date_to: z.string().date().optional(),
      }),
    },
    responses: {
      200: { description: 'Movement list', content: { 'application/json': { schema: SuccessResponseSchema(StockMovementListResponseSchema) } } },
      400: { description: 'Invalid query', content: { 'application/json': { schema: ErrorResponseSchema } } },
    },
  },
  create: {
    method: 'post' as const,
    path: '/api/inventory/movements',
    summary: 'Record stock movement',
    tags: ['Inventory'],
    security: [{ BearerAuth: [] }],
    request: { body: { content: { 'application/json': { schema: StockMovementCreateSchema } } } },
    responses: {
      201: { description: 'Created', content: { 'application/json': { schema: SuccessResponseSchema(StockMovementSchema) } } },
      400: { description: 'Validation error', content: { 'application/json': { schema: ErrorResponseSchema } } },
    },
  },
};
