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
ALTER TABLE orders ADD COLUMN courier_id INT NULL;
ALTER TABLE orders ADD INDEX idx_orders_courier (courier_id,status);
ALTER TABLE restaurants ADD COLUMN delivery_mode ENUM('own','external','choose') NOT NULL DEFAULT 'choose';
