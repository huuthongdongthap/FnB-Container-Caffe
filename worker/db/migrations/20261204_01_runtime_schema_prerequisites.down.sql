-- Runtime rollback intentionally retains append-only audit protection. These
-- triggers were introduced here, not by a nonexistent earlier audit migration.
-- Subscription triggers/index may already belong to schema.sql; preserve them.
-- Inventory columns/guards/indexes belong to 20261123_01 and are never touched.
-- New customer-facing tables remain intact so waitlist/favorite/vote data survives.
CREATE TABLE IF NOT EXISTS _skip_runtime_down_guard (
  ok INTEGER NOT NULL CONSTRAINT runtime_rollback_precondition CHECK (ok = 1)
);
INSERT INTO _skip_runtime_down_guard
SELECT CASE WHEN
  (SELECT COUNT(*) FROM sqlite_schema WHERE type='trigger' AND (
    (name='trg_audit_logs_no_update' AND tbl_name='audit_logs' AND
      replace(replace(replace(replace(sql,' ',''),char(9),''),char(10),''),char(13),'') = 'CREATETRIGGERtrg_audit_logs_no_updateBEFOREUPDATEONaudit_logsBEGINSELECTRAISE(ABORT,''audit_logsisappend-onlyandcannotbeupdated'');END') OR
    (name='trg_audit_logs_no_delete' AND tbl_name='audit_logs' AND
      replace(replace(replace(replace(sql,' ',''),char(9),''),char(10),''),char(13),'') = 'CREATETRIGGERtrg_audit_logs_no_deleteBEFOREDELETEONaudit_logsBEGINSELECTRAISE(ABORT,''audit_logsisappend-onlyandcannotbedeleted'');END') OR
    (name='trg_saas_audit_logs_no_update' AND tbl_name='saas_audit_logs' AND
      replace(replace(replace(replace(sql,' ',''),char(9),''),char(10),''),char(13),'') = 'CREATETRIGGERtrg_saas_audit_logs_no_updateBEFOREUPDATEONsaas_audit_logsBEGINSELECTRAISE(ABORT,''saas_audit_logsisappend-onlyandcannotbeupdated'');END') OR
    (name='trg_saas_audit_logs_no_delete' AND tbl_name='saas_audit_logs' AND
      replace(replace(replace(replace(sql,' ',''),char(9),''),char(10),''),char(13),'') = 'CREATETRIGGERtrg_saas_audit_logs_no_deleteBEFOREDELETEONsaas_audit_logsBEGINSELECTRAISE(ABORT,''saas_audit_logsisappend-onlyandcannotbedeleted'');END')
  )) = 4 AND
  (SELECT replace(replace(replace(replace(sql,' ',''),char(9),''),char(10),''),char(13),'') FROM sqlite_schema WHERE type='trigger' AND name='update_subscriptions_timestamp' AND tbl_name='subscriptions') =
    'CREATETRIGGERupdate_subscriptions_timestampAFTERUPDATEONsubscriptionsFOREACHROWBEGINUPDATEsubscriptionsSETupdated_at=datetime(''now'')WHEREid=NEW.id;END' AND
  (SELECT replace(replace(replace(replace(sql,' ',''),char(9),''),char(10),''),char(13),'') FROM sqlite_schema WHERE type='trigger' AND name='set_next_billing_on_insert' AND tbl_name='subscriptions') =
    'CREATETRIGGERset_next_billing_on_insertAFTERINSERTONsubscriptionsFOREACHROWBEGINUPDATEsubscriptionsSETnext_billing_date=NEW.current_period_endWHEREid=NEW.id;END' AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='trg_audit_logs_sync') AND
  NOT EXISTS (SELECT 1 FROM reservations WHERE customer_id IS NOT NULL) AND
  NOT EXISTS (SELECT 1 FROM reviews WHERE helpful_count != 0)
THEN 1 ELSE 0 END;

DROP INDEX IF EXISTS idx_review_helpful_votes_review;
DROP INDEX IF EXISTS idx_customer_favorites_lookup;
DROP INDEX IF EXISTS idx_waitlist_tenant_status;
DROP INDEX IF EXISTS idx_reservations_customer_id;
ALTER TABLE reviews DROP COLUMN helpful_count;
ALTER TABLE reservations DROP COLUMN customer_id;
DROP TABLE IF EXISTS _skip_runtime_down_guard;
