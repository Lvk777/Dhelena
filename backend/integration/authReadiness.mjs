// Fresh, disposable localhost PostgreSQL only; no production env files/providers.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import pg from 'pg';
const url = new URL(process.env.TEST_DATABASE_URL || '');
assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname));
assert.match(url.pathname, /^\/dhelenas_auth_[a-z0-9_]+$/);
for (const k of Object.keys(process.env)) if (/^(SUPABASE|MERCADO_PAGO|MELHOR_ENVIO|RESEND|WHATSAPP)/.test(k)) delete process.env[k];
process.env.DATABASE_URL = url.href; process.env.NODE_ENV = 'test'; process.env.JWT_SECRET = 'synthetic-auth-only';
const db = new pg.Pool({ connectionString: url.href, max: 12 });
const { ensureSupabaseProfile } = await import('../src/lib/supabaseProfile.js');
const { changeAdminAccess, readAdminAccess } = await import('../src/services/adminAccess.js');
const { pool } = await import('../src/config/db.js');
const express = (await import('express')).default, jwt = (await import('jsonwebtoken')).default;
const authRoutes = (await import('../src/routes/auth.js')).default, userRoutes = (await import('../src/routes/user.js')).default;
const orderRoutes = (await import('../src/routes/orders.js')).default;
const adminRoutes = (await import('../src/routes/admin.js')).default;
const bcrypt = (await import('bcryptjs')).default;
const tx = async fn => { const c = await db.connect(); try { await c.query('BEGIN'); const result = await fn(c); await c.query('COMMIT'); return result; } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); } };
let checks = 0, server;
const pass = name => { checks++; console.log('PASS ' + name); };
try {
    assert.equal((await db.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'")).rows[0].n, 0, 'Refuse nonempty DB');
    for (const name of ['001_init.sql', '002_profiles_rename.sql', '008_payments_shipping.sql', '009_profile_contact_fields.sql']) await db.query(await fs.readFile(new URL('../migrations/' + name, import.meta.url), 'utf8'));
    const hash = await bcrypt.hash('Existing123', 4);
    async function account(email, role = 'customer') { return (await db.query('INSERT INTO profiles(email,password_hash,full_name,role) VALUES($1,$2,$3,$4) RETURNING *', [email, hash, 'Synthetic account', role])).rows[0]; }
    const owner = await account('owner@example.test', 'admin'), staff = await account('staff@example.test'), other = await account('other@example.test');
    const legacy = await account('legacy@example.test');
    const authId = crypto.randomUUID();
    const order = (await db.query("INSERT INTO orders(order_number,user_id,subtotal,total,status,payment_status,snapshot) VALUES('AUTH-HISTORY-ONLY',$1,100,100,'recebido','pending','{}') RETURNING *", [legacy.id])).rows[0];
    const history = (await db.query('SELECT * FROM orders')).rows;
    const profiles = (await db.query('SELECT * FROM profiles ORDER BY id')).rows;
    const legacyUser = { id: authId, email: legacy.email, email_confirmed_at: 'confirmed' };
    assert.equal((await ensureSupabaseProfile(db, legacyUser)).id, legacy.id);
    const ownerAuthId = crypto.randomUUID();
    const ownerUser = { id: ownerAuthId, email: owner.email, email_confirmed_at: 'confirmed' };
    await assert.rejects(ensureSupabaseProfile(db, ownerUser), { status: 409 });
    assert.deepEqual(await readAdminAccess(owner, { db, env: {} }), { available: false, can_manage: false, collaborators: [] });
    pass('current schema preserves customer profiles, blocks unlinked admin claims and disables access management');
    for (const name of ['016_profile_auth_links.sql', '017_admin_authorities.sql']) {
        const sql = await fs.readFile(new URL('../migrations/' + name, import.meta.url), 'utf8');
        await db.query('BEGIN'); await db.query(sql); await db.query('ROLLBACK');
        const table = name.startsWith('016') ? 'profile_auth_links' : 'admin_authorities';
        assert.equal((await db.query('SELECT to_regclass($1) AS relation', ['public.' + table])).rows[0].relation, null);
        await tx(c => c.query(sql));
        assert.deepEqual((await db.query('SELECT * FROM profiles ORDER BY id')).rows, profiles);
        assert.deepEqual((await db.query('SELECT * FROM orders')).rows, history);
    }
    assert.equal((await db.query('SELECT count(*)::int AS n FROM admin_authorities')).rows[0].n, 0);
    pass('migrations 016/017 roll back, preserve all records and create no owner or permission grants');
    const ownerLinkAuthId = crypto.randomUUID();
    const ownerLinkUser = { id: ownerLinkAuthId, email: 'owner-auth@example.test', email_confirmed_at: 'confirmed' };
    await db.query('INSERT INTO profiles(id,email,password_hash,role) VALUES($1,$2,$3,$4)', [ownerLinkAuthId, ownerLinkUser.email, hash, 'customer']);
    await db.query('INSERT INTO profile_auth_links(auth_user_id,profile_id) VALUES($1,$2)', [ownerLinkAuthId, owner.id]);
    const ownerLinked = await ensureSupabaseProfile(db, ownerLinkUser);
    assert.equal(ownerLinked.id, owner.id); assert.equal(ownerLinked.role, 'admin');
    assert.equal(ownerLinked.email, ownerLinkUser.email);
    assert.equal((await db.query('SELECT email FROM profiles WHERE id=$1', [owner.id])).rows[0].email, owner.email);
    pass('explicit verified link takes precedence over the Auth customer profile without changing stored identities');
    await db.query('INSERT INTO profiles(id,email,password_hash,role) VALUES($1,$2,$3,$4)', [authId, 'confirmed-new@example.test', hash, 'customer']);
    await db.query('INSERT INTO profile_auth_links(auth_user_id,profile_id) VALUES($1,$2)', [authId, legacy.id]);
    const linked = await ensureSupabaseProfile(db, { ...legacyUser, email: 'confirmed-new@example.test', new_email: 'unconfirmed@example.test' });
    assert.equal(linked.id, legacy.id); assert.equal(linked.email, 'confirmed-new@example.test'); assert.equal(linked.identity_linked, true);
    assert.equal((await db.query('SELECT user_id FROM orders WHERE id=$1', [order.id])).rows[0].user_id, legacy.id);
    assert.deepEqual((await db.query('SELECT * FROM orders')).rows, history);
    pass('independently linked legacy account projects confirmed Auth email without changing UUID or financial history');
    await assert.rejects(ensureSupabaseProfile(db, { ...legacyUser, email: other.email }), { status: 409 });
    assert.equal((await db.query('SELECT email FROM profiles WHERE id=$1', [legacy.id])).rows[0].email, legacy.email);
    pass('conflicting confirmed email fails closed instead of merging identities');
    const newIdentity = { id: crypto.randomUUID(), email: 'google@example.test', email_confirmed_at: 'confirmed', user_metadata: { role: 'admin' } };
    const created = await Promise.all(Array.from({ length: 8 }, () => ensureSupabaseProfile(db, newIdentity)));
    assert.ok(created.every(p => p.id === newIdentity.id && p.role === 'customer'));
    assert.equal((await db.query('SELECT count(*)::int AS n FROM profiles WHERE id=$1', [newIdentity.id])).rows[0].n, 1);
    pass('concurrent first Google logins create one customer profile and ignore metadata admin');
    await db.query("INSERT INTO admin_authorities(profile_id,authority) VALUES($1,'owner')", [owner.id]);
    const actor = { ...owner, authProvider: 'supabase', identityVerified: true }, options = { db, env: { ADMIN_ACCESS_MANAGEMENT_ENABLED: 'true' }, transaction: tx };
    const grants = await Promise.all(Array.from({ length: 8 }, () => changeAdminAccess(actor, staff.id, { grant: true }, options)));
    assert.equal(grants.filter(g => !g.unchanged).length, 1);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n, 1);
    pass('concurrent grants serialize and produce exactly one role change and audit');
    await Promise.all(Array.from({ length: 8 }, () => changeAdminAccess(actor, staff.id, { grant: false }, options)));
    const revoked = (await db.query('SELECT * FROM profiles WHERE id=$1', [staff.id])).rows[0];
    assert.equal(revoked.role, 'customer'); assert.equal(revoked.email, staff.email); assert.equal(revoked.password_hash, staff.password_hash);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n, 2);
    pass('concurrent revocations are idempotent and preserve personal data');
    await db.query('UPDATE admin_authorities SET active=false WHERE profile_id=$1', [owner.id]);
    await assert.rejects(changeAdminAccess(actor, staff.id, { grant: true }, options), { status: 403 });
    assert.equal((await db.query('SELECT role FROM profiles WHERE id=$1', [staff.id])).rows[0].role, 'customer');
    pass('stale revoked owner cannot grant access');
    const app = express(); app.use(express.json()); app.use('/api/auth', authRoutes); app.use('/api', userRoutes); app.use('/api', orderRoutes); app.use('/api', adminRoutes);
    app.use((e, _req, res, _next) => res.status(e.status || 500).json({ error: 'synthetic error' }));
    server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    const token = jwt.sign({ id: staff.id, role: 'admin' }, process.env.JWT_SECRET);
    const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
    let response = await fetch(base + '/api/auth/me', { headers }); assert.equal((await response.json()).role, 'customer');
    response = await fetch(base + '/api/users', { headers }); assert.equal(response.status, 403);
    pass('an old admin JWT reads fresh database role and cannot access admin endpoints after revocation');
    response = await fetch(base + '/api/auth/me', { headers, method: 'PATCH', body: JSON.stringify({ role: 'admin', email: other.email }) }); assert.equal(response.status, 400);
    assert.equal((await db.query('SELECT role,email FROM profiles WHERE id=$1', [staff.id])).rows[0].role, 'customer');
    pass('self profile payload cannot grant privileges or change another email');
    // Ownership filtering deliberately conceals the existence of another customer's order.
    response = await fetch(base + '/api/orders/' + order.id, { headers }); assert.equal(response.status, 404);
    pass('customer cannot read another account financial history');
    response = await fetch(base + '/api/auth/change-password', { headers, method: 'POST', body: JSON.stringify({ currentPassword: 'wrong', newPassword: 'Customer123' }) }); assert.equal(response.status, 400);
    assert.equal((await db.query('SELECT password_hash FROM profiles WHERE id=$1', [staff.id])).rows[0].password_hash, hash);
    pass('local password change validates current identity and preserves hash on incorrect password');
    await db.query("INSERT INTO settings(key,value) VALUES('maintenance','{\"maintenance_mode\":true}')");
    for (const path of ['pix', 'card', 'method', 'method/preview']) {
        response = await fetch(base + '/api/orders/' + order.id + '/payment/' + path, { headers, method: 'POST', body: '{}' }); assert.equal(response.status, 503);
    }
    assert.deepEqual((await db.query('SELECT * FROM orders')).rows, history);
    pass('maintenance blocks customer payment creation/change before provider calls and preserves historical orders');
    // Test the isolated contact table using real PostgreSQL privileges and data.
    const beforeContacts = (await db.query('SELECT * FROM profiles ORDER BY id')).rows;
    for (const role of ['anon', 'authenticated', 'service_role']) {
        await db.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${role}') THEN CREATE ROLE ${role}; END IF; END $$`);
        await db.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO ${role}`);
    }
    const contactSql = await fs.readFile(new URL('../migrations/027_manual_customers.sql', import.meta.url), 'utf8');
    await db.query(contactSql);
    await db.query(contactSql);
    const linksSql = await fs.readFile(new URL('../migrations/029_customer_links.sql', import.meta.url), 'utf8');
    await db.query(linksSql); await db.query(linksSql);
    const { createManualCustomer, listManualCustomers, changeManualCustomer } = await import('../src/services/manualCustomers.js');
    const manual = { id: crypto.randomUUID(), full_name: 'Synthetic contact', email: 'physical@example.test', phone: '(11) 99999-1234' };
    const saved = await Promise.all(Array.from({ length: 4 }, () => createManualCustomer(db, manual, owner.id)));
    assert.equal(saved.filter(item => item.created).length, 1);
    assert.equal((await listManualCustomers(db)).length, 1);
    await assert.rejects(createManualCustomer(db, { ...manual, id: crypto.randomUUID() }, owner.id), { status: 409 });
    await assert.rejects(createManualCustomer(db, { ...manual, id: crypto.randomUUID(), email: other.email }, owner.id), { status: 409 });
    assert.deepEqual((await db.query('SELECT * FROM profiles ORDER BY id')).rows, beforeContacts);
    assert.deepEqual((await db.query('SELECT * FROM orders')).rows, history);
    assert.equal((await db.query("SELECT relrowsecurity FROM pg_class WHERE oid='public.manual_customers'::regclass")).rows[0].relrowsecurity, true);
    for (const role of ['anon', 'authenticated', 'service_role']) {
        for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
            assert.equal((await db.query("SELECT has_table_privilege($1,'public.manual_customers',$2) AS allowed", [role, privilege])).rows[0].allowed, false);
        }
    }
    const laterOnline = await ensureSupabaseProfile(db, { id: crypto.randomUUID(), email: manual.email, email_confirmed_at: 'confirmed' });
    assert.notEqual(laterOnline.id, manual.id);
    assert.equal(laterOnline.role, 'customer');
    assert.equal((await listManualCustomers(db)).length, 1);
    pass('manual contacts use private table, idempotent inserts, separate Auth identities and preserve orders/profiles');
    // Physical sales use the shared stock, never online orders or payment provider calls.
    await db.query("ALTER TABLE products ADD COLUMN IF NOT EXISTS historical_only boolean NOT NULL DEFAULT false");
    const physicalSql = await fs.readFile(new URL('../migrations/028_physical_sales.sql', import.meta.url), 'utf8');
    await db.query(physicalSql); await db.query(physicalSql);
    const { createPhysicalSale, cancelPhysicalSale, listPhysicalSales } = await import('../src/services/physicalSales.js');
    const insertProduct = async (name, stock) => (await db.query(
        "INSERT INTO products(name,price,status,colors,sizes) VALUES($1,10,'published',$2,$3) RETURNING id",
        [name, JSON.stringify([{ id:'green',name:'Verde',stock:{P:stock} }]), JSON.stringify(['P'])])).rows[0].id;
    const p1 = await insertProduct('Synthetic physical', 1);
    const p2 = await insertProduct('Synthetic second', 0);
    const variant = productId => ({ productId,colorId:'green',size:'P',qty:1,expected_unit_cents:1000 });
    const sale = { id:crypto.randomUUID(),customer_type:'manual',customer_id:manual.id,payment_method:'pix',payment_received:true,
        discount_cents:100,expected_total_cents:900,items:[variant(p1)] };
    const stock = async id => (await db.query('SELECT colors,sold_count FROM products WHERE id=$1',[id])).rows[0];
    await assert.rejects(createPhysicalSale(db,{...sale,items:[variant(p1),variant(p2)],expected_total_cents:1900},owner.id),{status:409});
    assert.equal((await stock(p1)).colors[0].stock.P,1);
    assert.equal((await listPhysicalSales(db,{})).count,0);
    const competing = [sale,{...sale,id:crypto.randomUUID()}];
    const results = await Promise.allSettled(competing.map(body => createPhysicalSale(db,body,owner.id)));
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(results.find(r=>r.status==='rejected').reason.status,409);
    const winner = competing[results.findIndex(r=>r.status==='fulfilled')];
    const duplicate = await createPhysicalSale(db,winner,owner.id);
    assert.equal(duplicate.created,false);
    assert.equal((await stock(p1)).colors[0].stock.P,0);
    assert.equal((await stock(p1)).sold_count,1);
    assert.equal((await listPhysicalSales(db,{customer_id:manual.id,customer_type:'manual'})).confirmed,1);
    const refund = {reason:'Synthetic return',restore_stock:true,refund_confirmed:true};
    await cancelPhysicalSale(db,winner.id,refund,owner.id);
    assert.equal((await cancelPhysicalSale(db,winner.id,refund,owner.id)).cancelled,false);
    assert.equal((await stock(p1)).colors[0].stock.P,1);
    const soldAgain = await createPhysicalSale(db,{...sale,id:crypto.randomUUID(),customer_type:'online',customer_id:other.id},owner.id);
    await cancelPhysicalSale(db,soldAgain.sale.id,{...refund,restore_stock:false},owner.id);
    assert.equal((await stock(p1)).colors[0].stock.P,0);
    assert.equal((await stock(p1)).sold_count,0);
    assert.equal(Number((await listPhysicalSales(db,{})).revenue_cents),0);
    const beforeLinkSales = (await db.query('SELECT * FROM physical_sales ORDER BY id')).rows;
    const beforeLinkProfiles = (await db.query('SELECT * FROM profiles ORDER BY id')).rows;
    await assert.rejects(changeManualCustomer(db,manual.id,{action:'link',profile_id:other.id},owner.id),{status:400});
    await assert.rejects(changeManualCustomer(db,manual.id,{action:'link',profile_id:owner.id,confirm_same_customer:true},owner.id),{status:404});
    const linkage={action:'link',profile_id:other.id,confirm_same_customer:true};
    await changeManualCustomer(db,manual.id,linkage,owner.id);
    assert.equal((await changeManualCustomer(db,manual.id,linkage,owner.id)).linked_profile_id,other.id);
    assert.equal((await listPhysicalSales(db,{customer_id:other.id,customer_type:'online'})).count,2);
    assert.equal((await listPhysicalSales(db,{customer_id:manual.id,customer_type:'manual'})).count,1);
    await assert.rejects(createPhysicalSale(db,{...sale,id:crypto.randomUUID()},owner.id),{status:404});
    await assert.rejects(changeManualCustomer(db,manual.id,{action:'archive'},owner.id),{status:409});
    const duplicateContact={id:crypto.randomUUID(),full_name:'Synthetic other contact',email:null,phone:null};
    await createManualCustomer(db,duplicateContact,owner.id);
    await assert.rejects(changeManualCustomer(db,duplicateContact.id,linkage,owner.id),{status:409});
    await assert.rejects(changeManualCustomer(db,manual.id,{action:'unlink',profile_id:laterOnline.id},owner.id),{status:409});
    await changeManualCustomer(db,manual.id,{action:'unlink',profile_id:other.id},owner.id);
    assert.equal((await listPhysicalSales(db,{customer_id:other.id,customer_type:'online'})).count,1);
    const archivedContact=await changeManualCustomer(db,manual.id,{action:'archive'},owner.id);
    assert.ok(archivedContact.archived_at);
    await assert.rejects(createPhysicalSale(db,{...sale,id:crypto.randomUUID()},owner.id),{status:404});
    await assert.rejects(changeManualCustomer(db,manual.id,linkage,owner.id),{status:409});
    assert.equal((await changeManualCustomer(db,manual.id,{action:'restore'},owner.id)).archived_at,null);
    assert.deepEqual((await db.query('SELECT * FROM physical_sales ORDER BY id')).rows,beforeLinkSales);
    assert.deepEqual((await db.query('SELECT * FROM profiles ORDER BY id')).rows,beforeLinkProfiles);
    response = await fetch(base+'/api/admin/manual-customers/'+manual.id,{headers,method:'PATCH',body:JSON.stringify(linkage)}); assert.equal(response.status,403);
    pass('only admin can associate and undo customer links, combine sales histories, archive and restore with no identity or sale mutation');
    assert.equal((await db.query("SELECT count(*)::integer AS n FROM stock_movements WHERE product_id=$1",[p1])).rows[0].n,3);
    assert.deepEqual((await db.query('SELECT * FROM orders')).rows,history);
    for (const table of ['physical_sales','physical_sale_items']) {
        assert.equal((await db.query('SELECT relrowsecurity FROM pg_class WHERE oid=$1::regclass',['public.'+table])).rows[0].relrowsecurity,true);
        for (const role of ['anon','authenticated','service_role']) for (const privilege of ['SELECT','INSERT','UPDATE','DELETE'])
            assert.equal((await db.query('SELECT has_table_privilege($1,$2,$3) AS allowed',[role,'public.'+table,privilege])).rows[0].allowed,false);
    }
    response = await fetch(base+'/api/admin/physical-sales',{headers}); assert.equal(response.status,403);
    response = await fetch(base+'/api/admin/physical-sales',{headers,method:'POST',body:JSON.stringify(sale)}); assert.equal(response.status,403);
    pass('physical sales share stock, rollback on shortage, prevent duplicate and concurrent sales, cancel with or without restock, protect private history');
    console.log('Auth PostgreSQL rehearsal: ' + checks + ' checks passed; synthetic data only');
} finally { if (server) await new Promise(resolve => server.close(resolve)); await db.end(); await pool.end(); }
