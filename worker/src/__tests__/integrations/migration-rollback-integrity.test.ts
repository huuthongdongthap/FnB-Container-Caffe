// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';

const directory = path.resolve(__dirname, '../../../db/migrations');
const migration = (down = false) => fs.readFileSync(path.join(directory,
  `20261204_02_catalog_tenant_keys${down ? '.down' : ''}.sql`), 'utf8');
const databases: DatabaseSync[] = [];
function fixture() {
  const db = new DatabaseSync(':memory:');
  databases.push(db);
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT UNIQUE NOT NULL,
      description TEXT, sort_order INTEGER DEFAULT 0, created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, display_name_vi TEXT, display_name_en TEXT,
      image_url TEXT, is_active INTEGER NOT NULL DEFAULT 1, location_id TEXT, tenant_id TEXT NOT NULL DEFAULT 'default');
    CREATE TABLE products (id TEXT PRIMARY KEY, category_id TEXT NOT NULL, name TEXT NOT NULL,
      price INTEGER NOT NULL, description TEXT, image_url TEXT, tags TEXT, badge TEXT,
      is_available BOOLEAN DEFAULT 1, created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, slug TEXT DEFAULT '', compare_at_price INTEGER,
      sort_order INTEGER DEFAULT 0, available INTEGER DEFAULT 1, category TEXT,
      tenant_id TEXT NOT NULL DEFAULT 'default', FOREIGN KEY (category_id) REFERENCES categories(id));
    CREATE TABLE cafe_tables (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL DEFAULT 'default', table_number TEXT NOT NULL);
    CREATE TABLE orders (id TEXT PRIMARY KEY, table_id TEXT REFERENCES cafe_tables(id));
    CREATE TABLE order_items (id TEXT PRIMARY KEY, order_id TEXT NOT NULL, product_id TEXT NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1, subtotal INTEGER NOT NULL, modifiers TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP, status TEXT DEFAULT 'pending', updated_at TEXT,
      tenant_id TEXT NOT NULL DEFAULT 'default', FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id));
    CREATE TRIGGER update_categories_timestamp AFTER UPDATE ON categories BEGIN
      UPDATE categories SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;
    CREATE TRIGGER update_products_timestamp AFTER UPDATE ON products BEGIN
      UPDATE products SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;
    CREATE INDEX idx_categories_slug ON categories(slug);
    CREATE INDEX idx_categories_sort_order ON categories(sort_order);
    CREATE INDEX idx_categories_tenant_id ON categories(tenant_id);
    INSERT INTO categories(id,name,slug) VALUES ('cat','Coffee','coffee');
    INSERT INTO products(id,category_id,name,price) VALUES ('product','cat','Latte',45000);
    INSERT INTO cafe_tables VALUES ('table','default','A1');
    INSERT INTO orders VALUES ('order','table');
    INSERT INTO order_items(id,order_id,product_id,quantity,subtotal,modifiers)
      VALUES ('item','order','product',2,90000,'{"milk":"oat"}');`);
  return db;
}
function apply(db: DatabaseSync, down = false) {
  db.exec('BEGIN');
  try { db.exec(migration(down)); db.exec('COMMIT'); }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
const rows = (db: DatabaseSync) => ['categories', 'products', 'order_items', 'orders', 'cafe_tables']
  .map(table => db.prepare(`SELECT rowid,* FROM ${table} ORDER BY rowid`).all());
afterEach(() => databases.splice(0).forEach(db => db.close()));

describe('catalog full-file migration integrity', () => {
  it('roundtrips populated FK-linked rows, rowids, constraints and triggers forward/down/forward', () => {
    const db = fixture();
    const before = rows(db);
    apply(db);
    expect(rows(db)).toEqual(before);
    db.exec("INSERT INTO categories(id,name,slug,tenant_id) VALUES ('other','Other','coffee','other')");
    expect(() => db.exec("INSERT INTO categories(id,name,slug) VALUES ('duplicate','Duplicate','coffee')")).toThrow(/UNIQUE/);
    db.exec("DELETE FROM categories WHERE id='other'");
    apply(db, true);
    expect(rows(db)).toEqual(before);
    expect(() => db.exec("INSERT INTO categories(id,name,slug,tenant_id) VALUES ('other','Other','coffee','other')")).toThrow(/UNIQUE/);
    expect(db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name LIKE '_skip_%' OR name LIKE '_rb_%'").get()).toEqual({ n: 0 });
    apply(db);
    expect(rows(db)).toEqual(before);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(() => db.exec("INSERT INTO order_items(id,order_id,product_id,subtotal) VALUES ('bad','order','absent',1)")).toThrow(/FOREIGN KEY/);
    db.exec("UPDATE categories SET updated_at='1900-01-01' WHERE id='cat'");
    expect(db.prepare("SELECT updated_at FROM categories WHERE id='cat'").get()?.updated_at).not.toBe('1900-01-01');
  });

  it.each([false, true])('rejects schema drift without changing retained rows (down=%s)', down => {
    const db = fixture();
    if (down) apply(db);
    db.exec('CREATE INDEX unexpected_catalog_index ON categories(name)');
    const before = rows(db);
    expect(() => apply(db, down)).toThrow(/CHECK/);
    expect(rows(db)).toEqual(before);
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE name='unexpected_catalog_index'").get()).toBeDefined();
  });

  it('rejects a reused known index name with incompatible uniqueness', () => {
    const db = fixture();
    db.exec('DROP INDEX idx_categories_sort_order; CREATE UNIQUE INDEX idx_categories_sort_order ON categories(sort_order)');
    const before = rows(db);
    expect(() => apply(db)).toThrow(/CHECK/);
    expect(rows(db)).toEqual(before);
    expect(() => db.exec("INSERT INTO categories(id,name,slug) VALUES ('other','Other','other')")).toThrow(/UNIQUE/);
  });

  it.each([false, true].flatMap(down => ['categories', 'CATEGORIES', 'CaTeGoRiEs', 'PRODUCTS'].map(target => ({ down, target }))))('rejects exempt table FK targets case-insensitively ($target, down=$down)', ({ down, target }) => {
    const db = fixture();
    if (down) apply(db);
    const parentId = target.toLowerCase() === 'categories' ? 'cat' : 'product';
    db.exec(`CREATE TABLE kds_stations(id TEXT PRIMARY KEY, categories TEXT REFERENCES ${target}(id) ON DELETE CASCADE);
      INSERT INTO kds_stations VALUES ('station','${parentId}');`);
    const before = rows(db);
    expect(() => apply(db, down)).toThrow(/CHECK/);
    expect(rows(db)).toEqual(before);
    expect(db.prepare('SELECT * FROM kds_stations').all()).toEqual([{ id: 'station', categories: parentId }]);
  });

  it('rejects cross-tenant slug collisions before rollback writes', () => {
    const db = fixture();
    apply(db);
    db.exec("INSERT INTO categories(id,name,slug,tenant_id) VALUES ('other','Other','coffee','other')");
    const before = rows(db);
    expect(() => apply(db, true)).toThrow(/CHECK/);
    expect(rows(db)).toEqual(before);
  });

  it.each([false, true])('rejects unknown cascading dependents (down=%s)', down => {
    const db = fixture();
    if (down) apply(db);
    db.exec(`CREATE TABLE product_dependents (id TEXT PRIMARY KEY, product_id TEXT REFERENCES products(id) ON DELETE CASCADE);
      INSERT INTO product_dependents VALUES ('child','product');`);
    const before = rows(db);
    expect(() => apply(db, down)).toThrow(/CHECK/);
    expect(rows(db)).toEqual(before);
    expect(db.prepare('SELECT * FROM product_dependents').all()).toEqual([{ id: 'child', product_id: 'product' }]);
  });
});
