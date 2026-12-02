import { OpenAPIHono } from '@hono/zod-openapi';
import { getCustomerMenuHandler, getMenuItemHandler } from './handlers';

export const catalogRouter = new OpenAPIHono()
  .get('/menu', getCustomerMenuHandler)
  .get('/menu/customer', getCustomerMenuHandler)
  .get('/menu/items/:id', getMenuItemHandler)
  .get('/menu/:id', getMenuItemHandler);
