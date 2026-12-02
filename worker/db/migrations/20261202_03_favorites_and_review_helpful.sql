-- Migration: Customer Favorites & Review Helpful Votes Persistence
-- Date: 2026-12-02

CREATE TABLE IF NOT EXISTS customer_favorites (
    tenant_id TEXT NOT NULL DEFAULT 'default',
    customer_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (tenant_id, customer_id, product_id)
);

CREATE INDEX IF NOT EXISTS idx_customer_favorites_lookup
    ON customer_favorites (tenant_id, customer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS review_helpful_votes (
    tenant_id TEXT NOT NULL DEFAULT 'default',
    review_id TEXT NOT NULL,
    voter_key TEXT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (tenant_id, review_id, voter_key)
);

CREATE INDEX IF NOT EXISTS idx_review_helpful_votes_review
    ON review_helpful_votes (tenant_id, review_id);

ALTER TABLE reviews ADD COLUMN helpful_count INTEGER NOT NULL DEFAULT 0;
