USE diningos;

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id SMALLINT UNSIGNED NOT NULL,
  permission_id SMALLINT UNSIGNED NOT NULL,
  PRIMARY KEY (role_id, permission_id),
  CONSTRAINT fk_rp_role FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
  CONSTRAINT fk_rp_permission FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS user_sessions (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at DATETIME NULL,
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_sessions_expiry (expires_at),
  INDEX idx_sessions_user (user_id)
) ENGINE=InnoDB;

INSERT IGNORE INTO permissions (permission_key, description) VALUES
('platform.manage', 'Manage platform and restaurant registrations'),
('staff.manage', 'Manage restaurant staff'),
('restaurant.settings', 'Manage restaurant settings'),
('menu.manage', 'Manage categories and menu items'),
('tables.manage', 'Manage dining tables and QR codes'),
('orders.manage', 'Create and manage orders'),
('billing.manage', 'Create invoices and record payments'),
('kitchen.manage', 'Manage kitchen preparation workflow'),
('inventory.view', 'View inventory'),
('inventory.manage', 'Manage ingredients and stock'),
('purchasing.manage', 'Manage suppliers and purchase orders'),
('expenses.manage', 'Manage restaurant expenses'),
('reports.view', 'View restaurant reports');

-- Super Admin receives all permissions.
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.name = 'super_admin';

-- Restaurant Admin receives all operational permissions except platform management.
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.name = 'restaurant_admin' AND p.permission_key <> 'platform.manage';

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name = 'cashier'
AND p.permission_key IN ('orders.manage','billing.manage','tables.manage','inventory.view');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name = 'kitchen_staff'
AND p.permission_key IN ('kitchen.manage','orders.manage');
