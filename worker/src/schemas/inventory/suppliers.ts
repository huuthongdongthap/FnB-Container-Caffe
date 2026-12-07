import { z } from '@hono/zod-openapi';
import {
  PaginationQuerySchema,
  PaginationMetaSchema,
  SuccessResponseSchema,
  ErrorResponseSchema,
  DateTimeSchema,
  QueryBooleanSchema,
} from '../common';
import { IdParamsSchema } from './common';

const PaymentTermsValueSchema = z.union([
  z.string().max(100),
  z.number().int().nonnegative(),
]);

export const SupplierSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(100),
  contact_person: z.string().max(100).nullable().optional(),
  contactName: z.string().max(100).nullable().optional(),
  email: z.string().nullable().optional(),
  phone: z.string().max(30).nullable().optional(),
  address: z.string().max(500).nullable().optional(),
  tax_id: z.string().max(50).nullable().optional(),
  taxId: z.string().max(50).nullable().optional(),
  payment_terms: PaymentTermsValueSchema.nullable().optional(),
  paymentTerms: PaymentTermsValueSchema.nullable().optional(),
  is_active: z.union([z.boolean(), z.number()]).optional(),
  isActive: z.boolean().optional(),
  notes: z.string().max(1000).nullable().optional(),
  created_at: DateTimeSchema.optional(),
  updated_at: DateTimeSchema.optional(),
}).passthrough().openapi('Supplier');

export const SupplierCreateSchema = z.object({
  name: z.string().min(1).max(100),
  contactName: z.string().max(100).optional(),
  contactPerson: z.string().max(100).optional(),
  contact_person: z.string().max(100).optional(),
  email: z.union([z.string().email(), z.literal('')]).optional(),
  phone: z.string().max(30).optional(),
  address: z.string().max(500).optional(),
  taxId: z.string().max(50).optional(),
  tax_id: z.string().max(50).optional(),
  paymentTerms: PaymentTermsValueSchema.optional(),
  payment_terms: PaymentTermsValueSchema.optional(),
  notes: z.string().max(1000).optional(),
}).openapi('SupplierCreate');

export const SupplierUpdateSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  contactName: z.string().max(100).optional(),
  contactPerson: z.string().max(100).optional(),
  contact_person: z.string().max(100).optional(),
  email: z.union([z.string().email(), z.literal('')]).optional(),
  phone: z.string().max(30).optional(),
  address: z.string().max(500).optional(),
  taxId: z.string().max(50).optional(),
  tax_id: z.string().max(50).optional(),
  paymentTerms: PaymentTermsValueSchema.optional(),
  payment_terms: PaymentTermsValueSchema.optional(),
  isActive: z.boolean().optional(),
  is_active: z.union([z.boolean(), z.number()]).optional(),
  notes: z.string().max(1000).optional(),
}).openapi('SupplierUpdate');

export const SupplierListResponseSchema = z.object({
  suppliers: z.array(SupplierSchema),
  meta: PaginationMetaSchema,
}).openapi('SupplierListResponse');

export type Supplier = z.infer<typeof SupplierSchema>;
export type SupplierCreate = z.infer<typeof SupplierCreateSchema>;
export type SupplierUpdate = z.infer<typeof SupplierUpdateSchema>;
export type SupplierListResponse = z.infer<typeof SupplierListResponseSchema>;

export const supplierRoutes = {
  list: {
    method: 'get' as const,
    path: '/api/inventory/suppliers',
    summary: 'List suppliers',
    tags: ['Inventory'],
    security: [{ BearerAuth: [] }],
    request: {
      query: PaginationQuerySchema.extend({
        isActive: z.coerce.boolean().optional(),
        is_active: z.coerce.boolean().optional(),
        search: z.string().optional(),
      }),
    },
    responses: {
      200: { description: 'Supplier list', content: { 'application/json': { schema: SuccessResponseSchema(SupplierListResponseSchema) } } },
    },
  },
  get: {
    method: 'get' as const,
    path: '/api/inventory/suppliers/{id}',
    summary: 'Get supplier by ID',
    tags: ['Inventory'],
    security: [{ BearerAuth: [] }],
    request: { params: IdParamsSchema },
    responses: {
      200: { description: 'Supplier details', content: { 'application/json': { schema: SuccessResponseSchema(SupplierSchema) } } },
      404: { description: 'Not found', content: { 'application/json': { schema: ErrorResponseSchema } } },
    },
  },
  create: {
    method: 'post' as const,
    path: '/api/inventory/suppliers',
    summary: 'Create new supplier',
    tags: ['Inventory'],
    security: [{ BearerAuth: [] }],
    request: { body: { content: { 'application/json': { schema: SupplierCreateSchema } } } },
    responses: {
      201: { description: 'Created', content: { 'application/json': { schema: SuccessResponseSchema(SupplierSchema) } } },
      400: { description: 'Validation error', content: { 'application/json': { schema: ErrorResponseSchema } } },
      409: { description: 'Duplicate supplier', content: { 'application/json': { schema: ErrorResponseSchema } } },
    },
  },
  update: {
    method: 'patch' as const,
    path: '/api/inventory/suppliers/{id}',
    summary: 'Update supplier',
    tags: ['Inventory'],
    security: [{ BearerAuth: [] }],
    request: { params: IdParamsSchema, body: { content: { 'application/json': { schema: SupplierUpdateSchema } } } },
    responses: {
      200: { description: 'Updated', content: { 'application/json': { schema: SuccessResponseSchema(SupplierSchema) } } },
      404: { description: 'Not found', content: { 'application/json': { schema: ErrorResponseSchema } } },
      409: { description: 'Duplicate supplier', content: { 'application/json': { schema: ErrorResponseSchema } } },
    },
  },
  delete: {
    method: 'delete' as const,
    path: '/api/inventory/suppliers/{id}',
    summary: 'Deactivate supplier',
    tags: ['Inventory'],
    security: [{ BearerAuth: [] }],
    request: { params: IdParamsSchema },
    responses: {
      200: { description: 'Deactivated', content: { 'application/json': { schema: SuccessResponseSchema(z.object({ id: z.string(), is_active: z.number() })) } } },
      404: { description: 'Not found', content: { 'application/json': { schema: ErrorResponseSchema } } },
      409: { description: 'Supplier has open purchase orders', content: { 'application/json': { schema: ErrorResponseSchema } } },
    },
  },
};
