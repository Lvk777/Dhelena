import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { randomUUID } from 'node:crypto';
import router from '../src/routes/admin.js';
import { pool } from '../src/config/db.js';
import { errorHandler } from '../src/middleware.js';
import { normalizeManualCustomer } from '../src/services/manualCustomers.js';

const valid = () => ({ id: randomUUID(), full_name: '  Cliente   Teste  ', email: ' TESTE@example.test ', phone: '(11) 99999-1234' });

test('normalizes optional contacts and rejects malformed fields', () => {
    const body = valid();
    assert.deepEqual(normalizeManualCustomer({ ...body, role: 'admin', password: 'ignored' }), {
        id: body.id, full_name: 'Cliente Teste', email: 'teste@example.test', phone: '11999991234'
    });
    assert.equal(normalizeManualCustomer({ ...body, email: '', phone: '' }).email, null);
    assert.equal(normalizeManualCustomer({ ...body, email: '', phone: '' }).phone, null);
    for (const patch of [{ id: 'not-uuid' }, { full_name: ' ' }, { email: 'bad' }, { phone: '11x123' }, { email: {} }, { phone: '()' }]) {
        assert.throws(() => normalizeManualCustomer({ ...body, ...patch }), { status: 400 });
    }
});

async function fixture(t) {
    const contacts = new Map();
    const audit = [];
    const queries = [];
    const query = async (sql, args = []) => {
        queries.push(sql);
        if (/^(BEGIN|COMMIT|ROLLBACK|SET LOCAL|SELECT pg_advisory)/.test(sql)) return { rows: [] };
        if (sql.includes('FROM public.manual_customers WHERE id')) return { rows: contacts.has(args[0]) ? [contacts.get(args[0])] : [] };
        if (sql.includes('FROM public.manual_customers ORDER BY')) return { rows: [...contacts.values()] };
        if (sql.includes('FROM profiles WHERE lower(email)')) return { rows: args[0] === 'online@example.test' ? [{}] : [] };
        if (sql.startsWith('INSERT INTO public.manual_customers')) {
            if (args[2] && [...contacts.values()].some(c => c.email === args[2])) throw Object.assign(new Error('unique'), { code: '23505' });
            const row = { id: args[0], full_name: args[1], email: args[2], phone: args[3], created_date: '2026-12-17T12:00:00Z' };
            contacts.set(row.id, row);
            return { rows: [row] };
        }
        if (sql.startsWith('INSERT INTO audit_logs')) { audit.push(args); return { rows: [] }; }
        assert.fail(sql);
    };
    t.mock.method(pool, 'connect', async () => ({ query, release() {} }));
    t.mock.method(pool, 'query', query);
    // Only the verified identity is mocked; real authorization and routing run.
    const app = express();
    app.use(express.json(), (req, _res, next) => {
        const role = req.headers['x-test-role'];
        if (role) { req.user = { id: 'admin-for-test', role }; req.authProvider = 'supabase'; req.adminStepUpVerified = true; req.supabaseSession = { aal: 'aal2' }; }
        next();
    });
    app.use('/api', router);
    app.use(errorHandler);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
    const request = (method, body, role = 'admin') => fetch(`http://127.0.0.1:${server.address().port}/api/admin/manual-customers`, {
        method, headers: { 'Content-Type': 'application/json', ...(role ? { 'x-test-role': role } : {}) },
        ...(method === 'POST' ? { body: JSON.stringify(body) } : {})
    });
    return { request, contacts, audit, queries };
}

test('unauthenticated and customer sessions cannot access the directory', async t => {
    const f = await fixture(t);
    for (const method of ['GET', 'POST']) {
        assert.equal((await f.request(method, valid(), '')).status, 401);
        assert.equal((await f.request(method, valid(), 'customer')).status, 403);
    }
    assert.equal(f.queries.length, 0);
});

test('creates, lists, deduplicates and replays contacts without creating profiles or orders', async t => {
    const f = await fixture(t);
    const body = valid();
    const created = await f.request('POST', body);
    assert.equal(created.status, 201);
    assert.equal(created.headers.get('cache-control'), 'no-store');
    assert.equal((await created.json()).full_name, 'Cliente Teste');
    assert.equal((await f.request('POST', body)).status, 200);
    assert.equal((await f.request('POST', { ...body, full_name: 'Other' })).status, 409);
    assert.equal((await f.request('POST', { ...valid(), email: 'online@example.test' })).status, 409);
    assert.equal((await f.request('POST', valid())).status, 409);
    assert.equal((await f.request('POST', { ...valid(), email: '', phone: '' })).status, 201);
    const listed = await f.request('GET');
    assert.equal(listed.headers.get('cache-control'), 'no-store');
    assert.equal((await listed.json()).length, 2);
    assert.equal(f.audit.length, 2);
    assert.equal(f.contacts.size, 2);
    assert.ok(!f.queries.some(q => /(?:INSERT INTO|UPDATE) (?:profiles|orders|auth\.users)/.test(q)));
    assert.ok(f.audit.every(args => args.length === 2));
});
