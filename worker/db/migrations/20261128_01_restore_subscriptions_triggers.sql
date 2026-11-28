-- Restore subscriptions triggers and next_billing_date index dropped during table rebuild.
-- Idempotent so fresh databases and upgraded databases converge on the exact canonical state.

CREATE INDEX IF NOT EXISTS idx_subscriptions_next_billing
ON subscriptions(next_billing_date);

CREATE TRIGGER IF NOT EXISTS update_subscriptions_timestamp
AFTER UPDATE ON subscriptions
FOR EACH ROW
BEGIN
  UPDATE subscriptions SET updated_at = datetime('now') WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS set_next_billing_on_insert
AFTER INSERT ON subscriptions
FOR EACH ROW
BEGIN
  UPDATE subscriptions SET next_billing_date = NEW.current_period_end WHERE id = NEW.id;
END;
