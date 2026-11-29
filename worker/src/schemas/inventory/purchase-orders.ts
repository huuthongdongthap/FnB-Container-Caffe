import { z } from '@hono/zod-openapi';
import {
  PaginationQuerySchema,
  PaginationMetaSchema,
  SuccessResponseSchema,
  ErrorResponseSchema,
  DateTimeSchema,
  ReferenceSchema,
} from '../common';
import { IdParamsSchema } from './common';

export const PurchaseOrderStatusEnum = z.enum([
  'draft',
  'pending',
  'ordered',
  'approved',
  'partial',
  'partially_received',
  'received',
  'cancelled',
]);

export const PurchaseOrderSchema = z.object({
  id: z.string().min(1),
  po_number: z.string().optional(),
  orderNumber: z.string().optional(),
  supplier_id: z.string().min(1).optional(),
  supplierId: z.string().min(1).optional(),
  supplier: ReferenceSchema.nullable().optional(),
  locationId: z.string().min(1).optional(),
  status: PurchaseOrderStatusEnum.default('draft'),
  items: z.array(z.object({
    ingredient_id: z.string().min(1).optional(),
    ingredientId: z.string().min(1).optional(),
    ingredient_name: z.string().optional(),
    ingredientName: z.string().optional(),
    quantity: z.number().positive(),
    unit_cost: z.number().nonnegative().optional(),
    unitCost: z.number().nonnegative().optional(),
    received_quantity: z.number().nonnegative().optional(),
    receivedQuantity: z.number().nonnegative().optional(),
  }).passthrough()).max(200).optional(),
  subtotal: z.number().nonnegative().optional(),
  tax: z.number().nonnegative().optional(),
  shipping: z.number().nonnegative().optional(),
  total: z.number().nonnegative().optional(),
  expected_delivery_date: z.string().nullable().optional(),
  received_date: DateTimeSchema.nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
  created_at: DateTimeSchema.optional(),
  updated_at: DateTimeSchema.optional(),
}).passthrough().openapi('PurchaseOrder');

export const PurchaseOrderItemInputSchema = z.object({
  ingredientId: z.string().min(1).optional(),
  ingredient_id: z.string().min(1).optional(),
  quantity: z.number().positive(),
  unitCost: z.number().nonnegative().optional(),
  unit_cost: z.number().nonnegative().optional(),
  unitPrice: z.number().nonnegative().optional(),
  unit_price: z.number().nonnegative().optional(),
  unit: z.string().max(20).optional(),
}).refine((item) => Boolean((item.ingredientId && item.ingredientId.trim()) || (item.ingredient_id && item.ingredient_id.trim())), {
  message: 'ingredientId is required',
  path: ['ingredientId'],
});

export const PurchaseOrderCreateSchema = z.object({
  supplierId: z.string().min(1).optional(),
  supplier_id: z.string().min(1).optional(),
  locationId: z.string().min(1).optional(),
  items: z.array(PurchaseOrderItemInputSchema).min(1).max(200),
  expectedDate: z.string().date().optional(),
  expectedDeliveryDate: z.string().date().optional(),
  expected_delivery_date: z.string().date().optional(),
  shipping: z.number().nonnegative().optional(),
  shippingCost: z.number().nonnegative().optional(),
  shipping_cost: z.number().nonnegative().optional(),
  tax: z.number().nonnegative().optional(),
  taxAmount: z.number().nonnegative().optional(),
  tax_amount: z.number().nonnegative().optional(),
  notes: z.string().max(1000).optional(),
}).refine((d) => Boolean((d.supplierId && d.supplierId.trim()) || (d.supplier_id && d.supplier_id.trim())), {
  message: 'supplierId is required',
  path: ['supplierId'],
}).openapi('PurchaseOrderCreate');

export const PurchaseOrderUpdateSchema = z.object({
  supplierId: z.string().min(1).optional(),
  supplier_id: z.string().min(1).optional(),
  status: PurchaseOrderStatusEnum.optional(),
  expectedDate: z.string().date().optional(),
  expectedDeliveryDate: z.string().date().optional(),
  expected_delivery_date: z.string().date().optional(),
  items: z.array(PurchaseOrderItemInputSchema).min(1).max(200).optional(),
  shipping: z.number().nonnegative().optional(),
  shippingCost: z.number().nonnegative().optional(),
  shipping_cost: z.number().nonnegative().optional(),
  tax: z.number().nonnegative().optional(),
  taxAmount: z.number().nonnegative().optional(),
  tax_amount: z.number().nonnegative().optional(),
  notes: z.string().max(1000).optional(),
}).openapi('PurchaseOrderUpdate');

export const PurchaseOrderListResponseSchema = z.object({
  orders: z.array(PurchaseOrderSchema),
  meta: PaginationMetaSchema,
}).openapi('PurchaseOrderListResponse');

export type PurchaseOrder = z.infer<typeof PurchaseOrderSchema>;
export type PurchaseOrderCreate = z.infer<typeof PurchaseOrderCreateSchema>;
export type PurchaseOrderUpdate = z.infer<typeof PurchaseOrderUpdateSchema>;
export type PurchaseOrderListResponse = z.infer<typeof PurchaseOrderListResponseSchema>;

export const purchaseOrderRoutes = {
  list: {
    method: 'get' as const,
    path: '/api/inventory/purchase-orders',
    summary: 'List purchase orders',
    tags: ['Inventory'],
    security: [{ BearerAuth: [] }],
    request: {
      query: PaginationQuerySchema.extend({
        supplierId: z.string().min(1).optional(),
        supplier_id: z.string().min(1).optional(),
        status: PurchaseOrderStatusEnum.optional(),
        dateFrom: z.string().date().optional(),
        dateTo: z.string().date().optional(),
      }),
    },
    responses: {
      200: { description: 'PO list', content: { 'application/json': { schema: SuccessResponseSchema(PurchaseOrderListResponseSchema) } } },
    },
  },
  get: {
    method: 'get' as const,
    path: '/api/inventory/purchase-orders/{id}',
    summary: 'Get purchase order by ID',
    tags: ['Inventory'],
    security: [{ BearerAuth: [] }],
    request: { params: IdParamsSchema },
    responses: {
      200: { description: 'PO details', content: { 'application/json': { schema: SuccessResponseSchema(PurchaseOrderSchema) } } },
      404: { description: 'Not found', content: { 'application/json': { schema: ErrorResponseSchema } } },
    },
  },
  create: {
    method: 'post' as const,
    path: '/api/inventory/purchase-orders',
    summary: 'Create purchase order',
    tags: ['Inventory'],
    security: [{ BearerAuth: [] }],
    request: { body: { content: { 'application/json': { schema: PurchaseOrderCreateSchema } } } },
    responses: {
      201: { description: 'Created', content: { 'application/json': { schema: SuccessResponseSchema(PurchaseOrderSchema) } } },
      400: { description: 'Validation error', content: { 'application/json': { schema: ErrorResponseSchema } } },
    },
  },
  update: {
    method: 'patch' as const,
    path: '/api/inventory/purchase-orders/{id}',
    summary: 'Update purchase order',
    tags: ['Inventory'],
    security: [{ BearerAuth: [] }],
    request: { params: IdParamsSchema, body: { content: { 'application/json': { schema: PurchaseOrderUpdateSchema } } } },
    responses: {
      200: { description: 'Updated', content: { 'application/json': { schema: SuccessResponseSchema(PurchaseOrderSchema) } } },
      404: { description: 'Not found', content: { 'application/json': { schema: ErrorResponseSchema } } },
    },
  },
  receive: {
    method: 'post' as const,
    path: '/api/inventory/purchase-orders/{id}/receive',
    summary: 'Receive purchase order items',
    tags: ['Inventory'],
    security: [{ BearerAuth: [] }],
    request: {
      params: IdParamsSchema,
      body: {
        content: {
          'application/json': {
            schema: z.object({
              receiptKey: z.string().min(1).max(200).optional(),
              receipt_key: z.string().min(1).max(200).optional(),
              idempotencyKey: z.string().min(1).max(200).optional(),
              idempotency_key: z.string().min(1).max(200).optional(),
              items: z.array(z.object({
                ingredientId: z.string().min(1).optional(),
                ingredient_id: z.string().min(1).optional(),
                receivedQuantity: z.number().nonnegative().optional(),
                received_quantity: z.number().nonnegative().optional(),
                unitCost: z.number().nonnegative().optional(),
                unit_cost: z.number().nonnegative().optional(),
              })).min(1).max(200),
            }),
          },
        },
      },
    },
    responses: {
      200: { description: 'Received', content: { 'application/json': { schema: SuccessResponseSchema(PurchaseOrderSchema) } } },
      404: { description: 'Not found', content: { 'application/json': { schema: ErrorResponseSchema } } },
      400: { description: 'Invalid items', content: { 'application/json': { schema: ErrorResponseSchema } } },
      409: { description: 'Invalid purchase order state', content: { 'application/json': { schema: ErrorResponseSchema } } },
    },
  },
};
