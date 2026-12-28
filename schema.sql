-- INSTALACION DESDE CERO: elimina deliveryapp y todos sus datos.
DROP DATABASE IF EXISTS deliveryapp;
CREATE DATABASE deliveryapp CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE deliveryapp;

CREATE TABLE IF NOT EXISTS restaurants (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  slug VARCHAR(80) NOT NULL UNIQUE,
  phone VARCHAR(40),
  address VARCHAR(500),
  city VARCHAR(100) DEFAULT 'Valencia',
  legal_name VARCHAR(150) NOT NULL DEFAULT '',
  tax_id VARCHAR(24) NOT NULL DEFAULT '',
  legal_address VARCHAR(500) NOT NULL DEFAULT '',
  legal_email VARCHAR(190) NOT NULL DEFAULT '',
  legal_registration VARCHAR(255) NOT NULL DEFAULT '',
  logo_url VARCHAR(500) NULL,
  delivery_formatted_address VARCHAR(500) NOT NULL DEFAULT '',
  delivery_street VARCHAR(180) NOT NULL DEFAULT '',
  delivery_number VARCHAR(40) NOT NULL DEFAULT '',
  delivery_city VARCHAR(120) NOT NULL DEFAULT '',
  delivery_province VARCHAR(120) NOT NULL DEFAULT '',
  delivery_postal_code VARCHAR(20) NOT NULL DEFAULT '',
  delivery_country VARCHAR(2) NOT NULL DEFAULT '',
  delivery_latitude DECIMAL(10,7) NULL,
  delivery_longitude DECIMAL(10,7) NULL,
  delivery_place_id VARCHAR(255) NOT NULL DEFAULT '',
  delivery_patio VARCHAR(120) NOT NULL DEFAULT '',
  delivery_base_cents INT NOT NULL DEFAULT 399,
  free_delivery_from_cents INT NOT NULL DEFAULT 3000,
  delivery_mode ENUM('own','external','choose') NOT NULL DEFAULT 'choose',
  opening_json TEXT NULL,
  category_order TEXT NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS admins (
  id INT AUTO_INCREMENT PRIMARY KEY,
  restaurant_id INT NOT NULL,
  email VARCHAR(190) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS products (
  id INT AUTO_INCREMENT PRIMARY KEY,
  restaurant_id INT NOT NULL,
  category VARCHAR(80) DEFAULT 'Pizzas',
  name VARCHAR(120) NOT NULL,
  description VARCHAR(255),
  image_url VARCHAR(500) NOT NULL DEFAULT '',
  image_description VARCHAR(255) NOT NULL DEFAULT '',
  price_cents INT NOT NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  options_json TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS promotions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  restaurant_id INT NOT NULL,
  code VARCHAR(32) NOT NULL,
  name VARCHAR(120) NOT NULL,
  promotion_type ENUM('percentage','buy_get') NOT NULL,
  percentage TINYINT UNSIGNED NULL,
  trigger_category VARCHAR(80) NULL,
  trigger_product_id INT NULL,
  trigger_quantity SMALLINT UNSIGNED NULL,
  reward_category VARCHAR(80) NULL,
  reward_product_id INT NULL,
  reward_quantity SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_promotions_restaurant_code (restaurant_id, code),
  INDEX idx_promotions_restaurant_active (restaurant_id, active),
  FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS delivery_zones (
  id INT AUTO_INCREMENT PRIMARY KEY,
  restaurant_id INT NOT NULL,
  name VARCHAR(100) NOT NULL,
  postal_codes VARCHAR(500),
  min_order_cents INT NOT NULL DEFAULT 0,
  delivery_fee_cents INT NOT NULL DEFAULT 399,
  active TINYINT(1) NOT NULL DEFAULT 1,
  FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS couriers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  restaurant_id INT NOT NULL,
  name VARCHAR(80) NOT NULL,
  phone VARCHAR(40) NOT NULL,
  available TINYINT(1) NOT NULL DEFAULT 1,
  access_token_hash CHAR(64) NULL,
  archived_at DATETIME NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_couriers_access (access_token_hash),
  INDEX idx_couriers_restaurant (restaurant_id,archived_at),
  FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS orders (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  customer_id INT NULL,
  restaurant_id INT NOT NULL,
  customer_name VARCHAR(120) NOT NULL,
  customer_phone VARCHAR(40) NOT NULL,
  delivery_address VARCHAR(500) NOT NULL,
  delivery_notes VARCHAR(500),
  payment_method ENUM('cash','card_on_delivery','online') NOT NULL DEFAULT 'cash',
  payment_status ENUM('pending','paid','failed','cancelled','refund_pending','refunded') NOT NULL DEFAULT 'pending',
  redsys_order VARCHAR(12) NULL,
  redsys_authorization_code VARCHAR(20) NULL,
  paid_at DATETIME NULL,
  refund_amount_cents INT NULL,
  refunded_at DATETIME NULL,
  payment_gateway VARCHAR(20) NULL,
  courier_id INT NULL,
  estimated_for DATETIME NULL,
  cancel_reason VARCHAR(200) NULL,
  customer_seen_stage VARCHAR(20) NULL,
  confirmation_sent_at DATETIME NULL,
  delivery_method ENUM('delivery','pickup') NOT NULL DEFAULT 'delivery',
  scheduled_for DATETIME NULL DEFAULT NULL,
  sales_channel ENUM('web','phone','telephone','counter') NOT NULL DEFAULT 'web',
  status ENUM('new','accepted','preparing','ready','delivery_requested','courier_assigned','out_for_delivery','delivered','cancelled') NOT NULL DEFAULT 'new',
  subtotal_cents INT NOT NULL,
  promo_code VARCHAR(32) NULL,
  discount_cents INT NOT NULL DEFAULT 0,
  delivery_cents INT NOT NULL DEFAULT 0,
  total_cents INT NOT NULL,
  provider VARCHAR(40),
  provider_order_id VARCHAR(160),
  provider_status VARCHAR(80),
  pickup_verification_code VARCHAR(36) NULL,
  delivery_verification_code VARCHAR(36) NULL,
  delivery_details_json LONGTEXT NULL,
  delivery_event_ms BIGINT NOT NULL DEFAULT 0,
  delivery_formatted_address VARCHAR(500) NULL,
  delivery_street VARCHAR(180) NULL,
  delivery_number VARCHAR(40) NULL,
  delivery_city VARCHAR(120) NULL,
  delivery_province VARCHAR(120) NULL,
  delivery_postal_code VARCHAR(20) NULL,
  delivery_country VARCHAR(2) NULL,
  delivery_latitude DECIMAL(10,7) NULL,
  delivery_longitude DECIMAL(10,7) NULL,
  delivery_place_id VARCHAR(255) NULL,
  delivery_apartment VARCHAR(120) NULL,
  delivery_patio VARCHAR(120) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_orders_redsys_order (redsys_order),
  INDEX idx_orders_courier (courier_id,status),
  INDEX idx_restaurant_status (restaurant_id,status),
  INDEX idx_restaurant_created (restaurant_id,created_at),
  INDEX idx_orders_customer (customer_id,created_at),
  FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS payment_gateways (
  restaurant_id INT NOT NULL,
  gateway VARCHAR(20) NOT NULL,
  active TINYINT(1) NOT NULL DEFAULT 0,
  environment ENUM('test','live') NOT NULL DEFAULT 'test',
  settings_json LONGTEXT NULL,
  secret_ciphertext LONGTEXT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (restaurant_id,gateway),
  FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS payment_attempts (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT NOT NULL,
  gateway VARCHAR(20) NOT NULL,
  environment ENUM('test','live') NULL,
  reference VARCHAR(50) NOT NULL,
  amount_cents INT NOT NULL,
  status ENUM('pending','failed','paid','refund_pending','refunded') NOT NULL DEFAULT 'pending',
  gateway_reference VARCHAR(80) NULL,
  authorization_code VARCHAR(20) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_payment_attempt_reference (gateway,reference),
  INDEX idx_payment_attempts_order (order_id),
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS order_items (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT NOT NULL,
  product_id INT NOT NULL,
  product_name TEXT NOT NULL,
  quantity INT NOT NULL,
  unit_price_cents INT NOT NULL,
  FOREIGN KEY(order_id) REFERENCES orders(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS order_events (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT NOT NULL,
  event_type VARCHAR(80) NOT NULL,
  payload_json LONGTEXT,
  provider_event_id VARCHAR(191) COLLATE utf8mb4_bin NULL,
  UNIQUE KEY uq_order_provider_event(order_id,provider_event_id),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_order_events(order_id,created_at),
  FOREIGN KEY(order_id) REFERENCES orders(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS delivery_providers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  restaurant_id INT NOT NULL,
  provider VARCHAR(40) NOT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 0,
  credentials_ciphertext LONGTEXT,
  settings_json LONGTEXT,
  webhook_secret_ciphertext LONGTEXT,
  last_test_status VARCHAR(20),
  last_test_error VARCHAR(500),
  last_tested_at TIMESTAMP NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_delivery_provider_restaurant (restaurant_id, provider),
  INDEX idx_delivery_provider_enabled (restaurant_id, enabled),
  FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
);

INSERT INTO restaurants(name,slug,phone,address)
SELECT 'Pizzería Demo','demo','+34000000000','Dirección pendiente'
WHERE NOT EXISTS (SELECT 1 FROM restaurants);

SET @rid=(SELECT id FROM restaurants ORDER BY id LIMIT 1);

INSERT INTO products(restaurant_id,category,name,description,price_cents,sort_order)
SELECT @rid,'Pizzas','Margarita','Tomate, mozzarella y albahaca',950,10
WHERE NOT EXISTS (SELECT 1 FROM products WHERE restaurant_id=@rid);
INSERT INTO products(restaurant_id,category,name,description,price_cents,sort_order)
SELECT @rid,'Pizzas','Pepperoni','Tomate, mozzarella y pepperoni',1150,20
WHERE NOT EXISTS (SELECT 1 FROM products WHERE restaurant_id=@rid AND name='Pepperoni');
INSERT INTO products(restaurant_id,category,name,description,price_cents,sort_order)
SELECT @rid,'Pizzas','4 Quesos','Mozzarella, gorgonzola, parmesano y emmental',1250,30
WHERE NOT EXISTS (SELECT 1 FROM products WHERE restaurant_id=@rid AND name='4 Quesos');
INSERT INTO products(restaurant_id,category,name,description,price_cents,sort_order)
SELECT @rid,'Pizzas','Prosciutto','Tomate, mozzarella y jamón',1150,40
WHERE NOT EXISTS (SELECT 1 FROM products WHERE restaurant_id=@rid AND name='Prosciutto');
INSERT INTO products(restaurant_id,category,name,description,price_cents,sort_order)
SELECT @rid,'Bebidas','Bebida','Refresco 330 ml',250,50
WHERE NOT EXISTS (SELECT 1 FROM products WHERE restaurant_id=@rid AND name='Bebida');

INSERT INTO delivery_zones(restaurant_id,name,postal_codes,min_order_cents,delivery_fee_cents)
SELECT @rid,'Zona estándar','46001,46002,46003,46004,46005,46006,46007,46008,46009,46010,46011,46012,46013,46014,46015,46016,46017,46018,46019,46020,46021,46022,46023,46024,46025,46026,46035',0,399
WHERE NOT EXISTS (SELECT 1 FROM delivery_zones WHERE restaurant_id=@rid);

CREATE TABLE IF NOT EXISTS customers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  email VARCHAR(190) NOT NULL UNIQUE,
  password_hash VARCHAR(255),
  password_setup_token_hash CHAR(64) NULL,
  password_setup_expires_at DATETIME NULL,
  password_reset_token_hash CHAR(64) NULL,
  password_reset_expires_at DATETIME NULL,
  google_sub VARCHAR(255) UNIQUE,
  profile_image_url VARCHAR(2048) NULL,
  phone VARCHAR(40) NOT NULL DEFAULT '',
  delivery_address VARCHAR(500) NOT NULL DEFAULT '',
  delivery_notes VARCHAR(500) NOT NULL DEFAULT '',
  delivery_formatted_address VARCHAR(500) NOT NULL DEFAULT '',
  delivery_street VARCHAR(180) NOT NULL DEFAULT '',
  delivery_number VARCHAR(40) NOT NULL DEFAULT '',
  delivery_city VARCHAR(120) NOT NULL DEFAULT '',
  delivery_province VARCHAR(120) NOT NULL DEFAULT '',
  delivery_postal_code VARCHAR(20) NOT NULL DEFAULT '',
  delivery_country VARCHAR(2) NOT NULL DEFAULT '',
  delivery_latitude DECIMAL(10,7) NULL,
  delivery_longitude DECIMAL(10,7) NULL,
  delivery_place_id VARCHAR(255) NOT NULL DEFAULT '',
  delivery_apartment VARCHAR(120) NOT NULL DEFAULT '',
  delivery_patio VARCHAR(120) NOT NULL DEFAULT '',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS restaurant_customers (
  restaurant_id INT NOT NULL,
  customer_id INT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (restaurant_id, customer_id),
  INDEX idx_restaurant_customers_customer (customer_id),
  FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
);

INSERT IGNORE INTO restaurant_customers (restaurant_id, customer_id)
SELECT DISTINCT restaurant_id, customer_id FROM orders WHERE customer_id IS NOT NULL;

INSERT IGNORE INTO restaurant_customers (restaurant_id, customer_id)
SELECT r.id, c.id FROM customers c CROSS JOIN restaurants r
WHERE (SELECT COUNT(*) FROM restaurants)=1
AND NOT EXISTS (SELECT 1 FROM restaurant_customers rc WHERE rc.customer_id=c.id);

CREATE TABLE IF NOT EXISTS auth_refresh_tokens (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  family_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  role ENUM('customer','admin') NOT NULL,
  subject_id INT NOT NULL,
  token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
  expires_at DATETIME NOT NULL,
  revoked_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_used_at DATETIME NULL,
  INDEX idx_auth_refresh_family (family_id, revoked_at),
  INDEX idx_auth_refresh_subject (role, subject_id)
);
