-- Rollback: Customer Favorites & Review Helpful Votes Persistence
-- Date: 2026-12-02

DROP INDEX IF EXISTS idx_review_helpful_votes_review;
DROP TABLE IF EXISTS review_helpful_votes;
DROP INDEX IF EXISTS idx_customer_favorites_lookup;
DROP TABLE IF EXISTS customer_favorites;
ALTER TABLE reviews DROP COLUMN helpful_count;
