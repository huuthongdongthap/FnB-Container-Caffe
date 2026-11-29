import { OpenAPIHono } from '@hono/zod-openapi';
import { requireAuth } from '../../middleware/auth';
import { tenantMiddleware } from '../../middleware/tenant';
import type { Env } from '../../types/env';
import { INVENTORY_READ_ROLES } from './inventory-auth';
import { registerIngredientHandlers } from './ingredient-handlers';
import { registerMovementHandlers } from './movement-handlers';
import { registerSupplierHandlers } from './supplier-handlers';
import { registerPurchaseOrderHandlers } from './purchase-order-handlers';

export const openApiInventoryRouter = new OpenAPIHono<{ Bindings: Env }>();

// Auth and tenant middleware for all inventory routes
openApiInventoryRouter.use('/api/inventory/*', requireAuth([...INVENTORY_READ_ROLES]));
openApiInventoryRouter.use('/api/inventory/*', tenantMiddleware);

// Register all inventory sub-handlers
registerIngredientHandlers(openApiInventoryRouter);
registerMovementHandlers(openApiInventoryRouter);
registerSupplierHandlers(openApiInventoryRouter);
registerPurchaseOrderHandlers(openApiInventoryRouter);

export default openApiInventoryRouter;
