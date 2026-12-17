const columns = 'id, full_name, email, phone, created_at AS created_date, linked_profile_id, linked_at, archived_at';
const invalid = (message, status = 400) => Object.assign(new Error(message), { status });

export function normalizeManualCustomer(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('Dados do cliente inválidos.');
    const { id, full_name, email, phone } = body;
    if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))
        throw invalid('Identificador do cadastro inválido.');
    const name = typeof full_name === 'string' ? full_name.trim().replace(/\s+/g, ' ') : '';
    if (name.length < 2 || name.length > 200 || /[\x00-\x1f\x7f]/.test(name))
        throw invalid('Informe o nome completo do cliente, com até 200 caracteres.');
    if (email != null && typeof email !== 'string') throw invalid('E-mail inválido.');
    const address = (email || '').trim().toLowerCase() || null;
    if (address && (address.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)))
        throw invalid('Informe um e-mail válido ou deixe o campo vazio.');
    if (phone != null && typeof phone !== 'string') throw invalid('Telefone inválido.');
    const rawPhone = (phone || '').trim();
    const number = rawPhone.replace(/[\s().-]/g, '') || null;
    if (rawPhone && (!number || !/^\+?[0-9]{10,15}$/.test(number)))
        throw invalid('Informe um telefone válido com DDD ou deixe o campo vazio.');
    return { id: id.toLowerCase(), full_name: name, email: address, phone: number };
}

export async function listManualCustomers(db) {
    const { rows } = await db.query(`SELECT ${columns} FROM public.manual_customers ORDER BY created_at DESC`);
    return rows;
}

export async function createManualCustomer(db, body, adminId) {
    const customer = normalizeManualCustomer(body);
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        await client.query("SET LOCAL lock_timeout = '5s'");
        // Serialize replay of the same request and concurrent uses of the same email.
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`manual-customer:${customer.id}`]);
        const prior = (await client.query(`SELECT ${columns} FROM public.manual_customers WHERE id = $1`, [customer.id])).rows[0];
        if (prior) {
            if (['full_name', 'email', 'phone'].some(key => prior[key] !== customer[key]))
                throw invalid('Este cadastro já foi salvo com outros dados. Atualize a lista.', 409);
            await client.query('COMMIT');
            return { customer: prior, created: false };
        }
        if (customer.email) {
            // Match the Auth provisioning lock; don't claim or modify online profiles.
            await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`supabase-profile:${customer.email}`]);
            const existing = await client.query('SELECT 1 FROM profiles WHERE lower(email) = $1 LIMIT 1', [customer.email]);
            if (existing.rows.length) throw invalid('Já existe um cadastro com este e-mail. Consulte a lista de clientes.', 409);
        }
        const { rows } = await client.query(`INSERT INTO public.manual_customers (id, full_name, email, phone)
            VALUES ($1, $2, $3, $4) RETURNING ${columns}`, [customer.id, customer.full_name, customer.email, customer.phone]);
        // Audit the action, not copies of the customer's personal information.
        await client.query(`INSERT INTO audit_logs (admin_id, action, entity_type, entity_id)
            VALUES ($1, 'customer.manual_created', 'manual_customer', $2)`, [adminId, customer.id]);
        await client.query('COMMIT');
        return { customer: rows[0], created: true };
    } catch (error) {
        await client.query('ROLLBACK');
        if (error.code === '23505') throw invalid('Já existe um cadastro com este e-mail. Consulte a lista de clientes.', 409);
        throw error;
    } finally {
        client.release();
    }
}

const validId = id => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

// A reversible administrative association, not a merge of accounts or sales rows.
export async function changeManualCustomer(db, id, body, adminId) {
    if (!validId(id) || !body || typeof body !== 'object' || Array.isArray(body)
        || !['link','unlink','archive','restore'].includes(body.action)) throw invalid('Ação de cadastro inválida.');
    const action = body.action;
    if ((action === 'link' || action === 'unlink') && !validId(body.profile_id)) throw invalid('Selecione o cliente online.');
    if (action === 'link' && body.confirm_same_customer !== true) throw invalid('Confirme que os cadastros são da mesma pessoa.');
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        await client.query("SET LOCAL lock_timeout = '5s'");
        const prior = (await client.query(`SELECT ${columns} FROM public.manual_customers WHERE id=$1 FOR UPDATE`,[id])).rows[0];
        if (!prior) throw invalid('Cadastro presencial não encontrado.',404);
        let changed = false;
        if (action === 'link') {
            if (prior.archived_at) throw invalid('Restaure o cadastro antes de vinculá-lo.',409);
            if (prior.linked_profile_id && prior.linked_profile_id !== body.profile_id) throw invalid('O cadastro já está vinculado. Desvincule primeiro.',409);
            const target = (await client.query("SELECT id FROM public.profiles WHERE id=$1 AND role='customer' FOR SHARE",[body.profile_id])).rows[0];
            if (!target) throw invalid('Cliente online não encontrado.',404);
            if (!prior.linked_profile_id) {
                await client.query('UPDATE public.manual_customers SET linked_profile_id=$1,linked_at=now(),linked_by=$2 WHERE id=$3',[target.id,adminId,id]);
                changed = true;
            }
        } else if (action === 'unlink') {
            if (prior.linked_profile_id && prior.linked_profile_id !== body.profile_id) throw invalid('O vínculo mudou. Atualize a lista.',409);
            if (prior.linked_profile_id) {
                await client.query('UPDATE public.manual_customers SET linked_profile_id=NULL,linked_at=NULL,linked_by=NULL WHERE id=$1',[id]);
                changed = true;
            }
        } else if (action === 'archive') {
            if (prior.linked_profile_id) throw invalid('Desvincule o cliente online antes de excluir este cadastro presencial.',409);
            if (!prior.archived_at) {
                await client.query('UPDATE public.manual_customers SET archived_at=now(),archived_by=$1 WHERE id=$2',[adminId,id]);
                changed = true;
            }
        } else if (prior.archived_at) {
            await client.query('UPDATE public.manual_customers SET archived_at=NULL,archived_by=NULL WHERE id=$1',[id]);
            changed = true;
        }
        if (changed) await client.query('INSERT INTO audit_logs (admin_id,action,entity_type,entity_id,changes) VALUES ($1,$2,$3,$4,$5)',
            [adminId,'customer.manual_'+action,'manual_customer',id,JSON.stringify(action==='link'||action==='unlink'?{ profile_id:body.profile_id }:{})]);
        const result = (await client.query(`SELECT ${columns} FROM public.manual_customers WHERE id=$1`,[id])).rows[0];
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK');
        if (error.code === '23505') throw invalid('Este cliente online já está vinculado a outro cadastro presencial.',409);
        if (['40P01','40001','55P03'].includes(error.code)) throw invalid('O cadastro está sendo atualizado. Tente novamente.',409);
        throw error;
    } finally { client.release(); }
}
