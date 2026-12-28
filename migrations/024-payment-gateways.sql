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
INSERT IGNORE INTO payment_attempts(order_id,gateway,reference,amount_cents,status,authorization_code)
SELECT id,'redsys',redsys_order,total_cents,CASE payment_status WHEN 'cancelled' THEN 'failed' ELSE payment_status END,redsys_authorization_code
FROM orders WHERE redsys_order IS NOT NULL AND payment_gateway IS NULL;
