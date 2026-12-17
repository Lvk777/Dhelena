import { createHash } from 'node:crypto';
import { checkoutCents } from '../lib/checkoutDiscount.js';
import { resolveCatalogLine } from '../lib/orderPricing.js';
import { reserveVariantStock, restoreVariantStock } from '../lib/variantStock.js';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const money = v => Number.isSafeInteger(v) && v >= 0 && v <= 100_000_000;
const allowedMethods = ['pix', 'dinheiro', 'credito', 'debito'];
const sourceFields = { manual: 'manual_customer_id', online: 'profile_id' };
const saleSelect = `SELECT s.id,s.manual_customer_id,s.profile_id,s.customer_name,s.payment_method,
    s.subtotal_cents,s.discount_cents,s.total_cents,s.created_at,s.cancelled_at,s.cancel_reason,s.stock_restored,
    COALESCE((SELECT jsonb_agg(to_jsonb(i) - 'sale_id' ORDER BY i.product_name,i.color_name,i.size)
        FROM public.physical_sale_items i WHERE i.sale_id=s.id),'[]'::jsonb) AS items
    FROM public.physical_sales s`;

export function normalizePhysicalSale(body) {
    if (!body || typeof body !== 'object' || !uuid(body.id) || !uuid(body.customer_id)
        || typeof body.customer_type !== 'string' || !Object.hasOwn(sourceFields, body.customer_type)) throw fail('Informe um cliente válido.');
    if (!allowedMethods.includes(body.payment_method)) throw fail('Informe uma forma de pagamento válida.');
    if (body.payment_received !== true) throw fail('Confirme que o pagamento já foi recebido presencialmente.');
    if (!money(body.discount_cents) || !money(body.expected_total_cents) || body.expected_total_cents <= 0)
        throw fail('Confira os valores da venda.');
    if (!Array.isArray(body.items) || !body.items.length || body.items.length > 100) throw fail('Inclua os produtos da venda.');
    const merged = new Map();
    for (const row of body.items) {
        if (!row || !uuid(row.productId) || typeof row.colorId !== 'string' || !row.colorId.trim()
            || row.colorId.length > 200 || typeof row.size !== 'string' || !row.size.trim() || row.size.length > 80
            || !Number.isInteger(row.qty) || row.qty < 1 || row.qty > 1000
            || !money(row.expected_unit_cents) || row.expected_unit_cents <= 0)
            throw fail('Confira as cores, tamanhos, quantidades e preços selecionados.');
        const line = { productId: row.productId.toLowerCase(), colorId: row.colorId, size: row.size, qty: row.qty, expected_unit_cents: row.expected_unit_cents };
        const key = JSON.stringify([line.productId, line.colorId, line.size]);
        const previous = merged.get(key);
        if (previous) {
            if (previous.expected_unit_cents !== line.expected_unit_cents) throw fail('Preços divergentes na mesma variação.');
            previous.qty += line.qty;
            if (previous.qty > 1000) throw fail('Quantidade acima do limite por variação.');
        } else merged.set(key, line);
    }
    const items = [...merged.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, item]) => item);
    const request = { customer_id: body.customer_id.toLowerCase(), customer_type: body.customer_type, payment_method: body.payment_method,
        discount_cents: body.discount_cents, expected_total_cents: body.expected_total_cents, items };
    return { ...request, id: body.id.toLowerCase(), fingerprint: createHash('sha256').update(JSON.stringify(request)).digest('hex') };
}

async function transaction(db, fn) {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        await client.query("SET LOCAL lock_timeout = '5s'");
        const result = await fn(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK');
        if (['40P01','40001','55P03'].includes(error.code))
            throw fail('O estoque está sendo atualizado. Tente novamente com os mesmos dados.', 409);
        throw error;
    } finally { client.release(); }
}

async function getSale(db, id) {
    return (await db.query(saleSelect + ' WHERE s.id=$1', [id])).rows[0];
}

async function lockProducts(client, ids) {
    const unique = [...new Set(ids)].sort();
    // Lock the same product rows as online reservations; never use a separate stock counter.
    const { rows } = await client.query('SELECT id,name,sku,status,historical_only,price,sale_price,colors,sizes,sold_count FROM products WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE', [unique]);
    if (rows.length !== unique.length) throw fail('Um dos produtos não está mais disponível.', 409);
    return new Map(rows.map(p => [p.id, { ...p, colors: structuredClone(p.colors), delta: 0 }]));
}

async function movement(client, saleId, line, stock, adminId, type) {
    await client.query(`INSERT INTO stock_movements
        (product_id,type,quantity,color_id,size,previous_stock,new_stock,reason,admin_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [line.product_id,type,stock.newStock-stock.previousStock,line.color_id,line.size,stock.previousStock,stock.newStock,
            `${type === 'sale' ? 'Venda presencial' : 'Cancelamento presencial'} ${saleId}`,adminId]);
}

export async function createPhysicalSale(db, body, adminId) {
    const request = normalizePhysicalSale(body);
    return transaction(db, async client => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`physical-sale:${request.id}`]);
        const existing = (await client.query('SELECT request_fingerprint FROM public.physical_sales WHERE id=$1', [request.id])).rows[0];
        if (existing) {
            if (existing.request_fingerprint !== request.fingerprint) throw fail('Esta venda já foi registrada com outros dados. Consulte o histórico.', 409);
            return { sale: await getSale(client, request.id), created: false };
        }
        const customerSql = request.customer_type === 'manual'
            ? 'SELECT id,full_name FROM public.manual_customers WHERE id=$1 AND archived_at IS NULL AND linked_profile_id IS NULL FOR SHARE'
            : "SELECT id,full_name,email FROM profiles WHERE id=$1 AND role='customer' FOR SHARE";
        const customer = (await client.query(customerSql, [request.customer_id])).rows[0];
        if (!customer) throw fail('Cliente não encontrado.', 404);
        const products = await lockProducts(client, request.items.map(i => i.productId));
        let subtotal = 0;
        const lines = [];
        for (const item of request.items) {
            const product = products.get(item.productId);
            if (product.historical_only) throw fail('Produto histórico não pode ser vendido.', 409);
            const { color, quantity, unitPrice } = resolveCatalogLine(product, item);
            const unit = checkoutCents(unitPrice);
            if (!unit || unit !== item.expected_unit_cents) throw fail('O preço do produto mudou. Atualize o catálogo e revise a venda.', 409);
            const stock = reserveVariantStock(product, color, item.size, quantity);
            subtotal += unit * quantity;
            product.delta += quantity;
            lines.push({ product_id: product.id, product_name: product.name, product_sku: product.sku,
                color_id: item.colorId, color_name: color.name || item.colorId, size: item.size, quantity, unit_cents: unit, stock });
        }
        const total = subtotal - request.discount_cents;
        if (!money(subtotal) || !money(total) || total <= 0 || total !== request.expected_total_cents)
            throw fail('O total da venda mudou ou o desconto é inválido. Confira antes de confirmar.', 409);
        await client.query(`INSERT INTO public.physical_sales
            (id,manual_customer_id,profile_id,customer_name,payment_method,subtotal_cents,discount_cents,total_cents,request_fingerprint,created_by)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
            [request.id,request.customer_type==='manual'?customer.id:null,request.customer_type==='online'?customer.id:null,
                customer.full_name || customer.email || 'Cliente',request.payment_method,subtotal,request.discount_cents,total,request.fingerprint,adminId]);
        for (const line of lines) {
            await client.query(`INSERT INTO public.physical_sale_items
                (sale_id,product_id,product_name,product_sku,color_id,color_name,size,quantity,unit_cents)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
                [request.id,line.product_id,line.product_name,line.product_sku,line.color_id,line.color_name,line.size,line.quantity,line.unit_cents]);
            await movement(client, request.id, line, line.stock, adminId, 'sale');
        }
        for (const product of products.values())
            await client.query('UPDATE products SET colors=$1,sold_count=COALESCE(sold_count,0)+$2,updated_date=now() WHERE id=$3',
                [JSON.stringify(product.colors),product.delta,product.id]);
        await client.query("INSERT INTO audit_logs(admin_id,action,entity_type,entity_id) VALUES($1,'sale.physical_created','physical_sale',$2)", [adminId,request.id]);
        return { sale: await getSale(client, request.id), created: true };
    });
}

export async function cancelPhysicalSale(db, id, body, adminId) {
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
    if (!uuid(id) || reason.length < 5 || reason.length > 500 || typeof body?.restore_stock !== 'boolean' || body?.refund_confirmed !== true)
        throw fail('Informe o motivo, confirme a devolução do pagamento externo e escolha se deve repor estoque.');
    return transaction(db, async client => {
        const prior = (await client.query('SELECT * FROM public.physical_sales WHERE id=$1 FOR UPDATE', [id])).rows[0];
        if (!prior) throw fail('Venda não encontrada.', 404);
        if (prior.cancelled_at) {
            if (prior.stock_restored !== body.restore_stock || prior.cancel_reason !== reason) throw fail('Venda já cancelada com outra decisão.', 409);
            return { sale: await getSale(client,id), cancelled: false };
        }
        const { rows: lines } = await client.query('SELECT * FROM public.physical_sale_items WHERE sale_id=$1 ORDER BY product_id,color_id,size', [id]);
        const products = await lockProducts(client, lines.map(i => i.product_id));
        for (const line of lines) {
            const product = products.get(line.product_id);
            product.delta += line.quantity;
            if (!body.restore_stock) continue;
            if (product.historical_only) throw fail('Produto histórico exige conciliação antes da reposição.', 409);
            const color = product.colors.find(c => c.id === line.color_id);
            if (!color) throw fail('A variação mudou. Confira o estoque antes da reposição.', 409);
            const stock = restoreVariantStock(product, color, line.size, line.quantity);
            await movement(client,id,line,stock,adminId,'cancel');
        }
        for (const product of products.values()) {
            // If items are not physically returned, don't write their stock.
            if (Number(product.sold_count) < product.delta) throw fail('Contagem de vendas exige conciliação.', 409);
            if (body.restore_stock)
                await client.query('UPDATE products SET colors=$1,sold_count=sold_count-$2,updated_date=now() WHERE id=$3', [JSON.stringify(product.colors),product.delta,product.id]);
            else
                await client.query('UPDATE products SET sold_count=sold_count-$1,updated_date=now() WHERE id=$2', [product.delta,product.id]);
        }
        await client.query('UPDATE public.physical_sales SET cancelled_at=now(),cancelled_by=$1,cancel_reason=$2,stock_restored=$3 WHERE id=$4',
            [adminId,reason,body.restore_stock,id]);
        await client.query("INSERT INTO audit_logs(admin_id,action,entity_type,entity_id,changes) VALUES($1,'sale.physical_cancelled','physical_sale',$2,$3)", [adminId,id,JSON.stringify({ stock_restored:body.restore_stock })]);
        return { sale: await getSale(client,id), cancelled: true };
    });
}

export async function listPhysicalSales(db, query) {
    const params = [];
    let where = '';
    if (query.customer_id || query.customer_type) {
        if (!uuid(query.customer_id) || typeof query.customer_type !== 'string' || !Object.hasOwn(sourceFields, query.customer_type)) throw fail('Cliente inválido.');
        params.push(query.customer_id);
        where = query.customer_type === 'online'
            ? ' WHERE (s.profile_id=$1 OR s.manual_customer_id IN (SELECT id FROM public.manual_customers WHERE linked_profile_id=$1))'
            : ' WHERE s.manual_customer_id=$1';
    }
    const page = Number(query.page || 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000) throw fail('Página inválida.');
    const count = (await db.query(`SELECT count(*)::integer AS count, count(*) FILTER(WHERE cancelled_at IS NULL)::integer AS confirmed,
        COALESCE(sum(total_cents) FILTER(WHERE cancelled_at IS NULL),0) AS revenue_cents FROM public.physical_sales s`+where,params)).rows[0];
    const rows = (await db.query(saleSelect + where + ` ORDER BY s.created_at DESC,s.id DESC LIMIT 50 OFFSET ${(page-1)*50}`,params)).rows;
    return { sales: rows, ...count, page };
}
