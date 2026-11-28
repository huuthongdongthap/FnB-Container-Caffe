-- Rollback for 20261029_01_customer_promotions_tenant_readiness.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_loyalty_audit_created;
DROP INDEX IF EXISTS idx_loyalty_audit_customer;
DROP INDEX IF EXISTS idx_signup_bonus_log_campaign;
DROP INDEX IF EXISTS idx_bonus_campaigns_active;
DROP INDEX IF EXISTS idx_bonus_campaigns_code;
DROP INDEX IF EXISTS idx_promotion_usages_customer;
DROP INDEX IF EXISTS idx_promotion_redemptions_code;
DROP INDEX IF EXISTS idx_promotion_redemptions_order;
DROP INDEX IF EXISTS idx_promotions_active;
DROP TABLE IF EXISTS loyalty_audit_log;
DROP TABLE IF EXISTS signup_bonus_log;
DROP TABLE IF EXISTS bonus_campaigns;
DROP TABLE IF EXISTS promotion_usages;
DROP TABLE IF EXISTS promotion_redemptions;
DROP TABLE IF EXISTS promotions;
