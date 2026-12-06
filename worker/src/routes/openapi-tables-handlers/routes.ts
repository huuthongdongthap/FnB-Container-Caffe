import { OpenAPIHono } from '@hono/zod-openapi';
import { requireAuth } from '../../middleware/auth';
import type { Env } from '../../types/env';
import { registerTableBulkStatusHandler, registerTableCrudHandlers } from './table-crud-handlers';
import { registerZoneCrudHandlers } from './zone-crud-handlers';

const OPENAPI_TABLE_ROLES = ['owner', 'manager', 'supervisor', 'staff', 'admin', 'waiter', 'phuc_vu', 'cashier'];

export const openApiTablesRouter = new OpenAPIHono<{ Bindings: Env }>();

// Apply auth middleware to all routes (full router kept for OpenAPI doc generation & direct tests)
openApiTablesRouter.use('/api/tables', requireAuth(OPENAPI_TABLE_ROLES));
openApiTablesRouter.use('/api/tables/*', requireAuth(OPENAPI_TABLE_ROLES));
openApiTablesRouter.use('/api/table-zones', requireAuth(OPENAPI_TABLE_ROLES));
openApiTablesRouter.use('/api/table-zones/*', requireAuth(OPENAPI_TABLE_ROLES));

// Register static zone handlers before dynamic /api/tables/:id handlers
registerZoneCrudHandlers(openApiTablesRouter);
registerTableCrudHandlers(openApiTablesRouter);

// Mounted in worker/src/index.ts alongside domain tablesRouter without shadowing /api/tables CRUD
export const openApiTableZonesRouter = new OpenAPIHono<{ Bindings: Env }>();
openApiTableZonesRouter.use('/api/table-zones', requireAuth(OPENAPI_TABLE_ROLES));
openApiTableZonesRouter.use('/api/table-zones/*', requireAuth(OPENAPI_TABLE_ROLES));
openApiTableZonesRouter.use('/api/tables/bulk-status', requireAuth(OPENAPI_TABLE_ROLES));
registerZoneCrudHandlers(openApiTableZonesRouter);
registerTableBulkStatusHandler(openApiTableZonesRouter);

export default openApiTablesRouter;
