ALTER TABLE products ADD COLUMN options_json TEXT NULL;
ALTER TABLE order_items MODIFY product_name TEXT NOT NULL;
