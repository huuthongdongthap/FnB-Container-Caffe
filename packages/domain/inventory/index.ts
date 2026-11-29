// @aura/domain-inventory — Inventory bounded context
// model
export type {
  InventoryItem,
  InventoryTransaction,
  InventorySnapshot,
  InventoryCategory,
  InventoryTransactionType,
  ReferenceType,
} from './src/model/inventory-types';
export type { InventoryItemInput, InventoryTransactionInput } from './src/model/inventory-schemas';
export { inventoryItemSchema, inventoryTransactionSchema } from './src/model/inventory-schemas';
// routes
export { inventoryCRUD, inventoryTransactions, inventorySnapshots } from './src/routes';
// policies
export {
  UnitConversionError,
  normalizeUnit,
  convertUnit,
  convertRecipeQuantity,
} from './src/policies/unit-conversion';
export {
  escapeLikePattern,
  calculateWeightedAverageCost,
  mapMovementToTransactionType,
  mapMovementReferenceType,
  isSchemaCompatError,
  isCasConflictError,
  isUniqueConstraintError,
  getTableColumns,
  buildStockGuardStmt,
  buildPoStateGuardStmt,
  runAtomicBatch,
  executeAtomicStockMutation,
} from './src/policies/canonical-ledger';
export type {
  CanonicalD1Database,
  CanonicalD1Statement,
  AtomicStockMutationInput,
  AtomicStockMutationResult,
  MirrorItemSnapshot,
} from './src/policies/canonical-ledger';
export { deductInventoryForOrder, restoreInventoryForOrder } from './src/routes/order-deduction';
export { deductIngredientsForOrder, calculateBomDepletion, getRecipeForProduct } from './src/policies/bom-policy';
export {
  getCanonicalRecipe,
  calculateOrderConsumption,
  deductOrderStock,
  calculateProductMargin,
} from './src/policies/inventory-recipe-policy';
export type {
  CanonicalRecipe,
  CanonicalRecipeComponent,
  OrderConsumptionCalculation,
  StockDeductionResult,
} from './src/policies/inventory-recipe-policy';
export {
  createCanonicalPurchaseOrder,
  receivePurchaseOrder,
  cancelPurchaseOrder,
  mapSupplierToErpnext,
} from './src/policies/purchasing-receiving-policy';
export type {
  ReceiveItemInput,
  ReceivePurchaseOrderResult,
} from './src/policies/purchasing-receiving-policy';
// types
export type { Supplier, PurchaseOrderInput, RecipeComponent, Recipe } from './src/model/supplier-policy';
