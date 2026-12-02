import { Hono } from 'hono';
import type { Env } from '../../types/env';
import { registerProfileHandlers } from './profile-handlers';
import { registerFavoritesHandlers } from './favorites-handlers';
import { registerAdminHandlers } from './admin-handlers';

export const customersRouter = new Hono<{ Bindings: Env }>();

registerProfileHandlers(customersRouter);
registerFavoritesHandlers(customersRouter);
registerAdminHandlers(customersRouter);

export default customersRouter;
