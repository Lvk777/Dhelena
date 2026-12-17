import { Router } from 'express';
import { pool } from '../config/db.js';
import { auth, requireAdmin } from '../middleware.js';
import { analyticsLimiter } from '../middleware/rateLimiters.js';
import { parseOperationalStart } from '../services/launchSummary.js';

const router = Router();

// ─── Allowlist of permitted event names ──────────────────────────
const ALLOWED_EVENTS = new Set([
    'page_view',
    'product_view',
    'add_to_cart',
    'remove_from_cart',
    'favorite',
    'begin_checkout',
    'sign_up',
    'login',
    'order_created',
    'search',
]);

// ─── Helper: parse device info from user-agent ───────────────────
function parseUserAgent(ua) {
    const uaLower = (ua || '').toLowerCase();
    let device_type = 'desktop';
    if (/mobile|android.*mobile|iphone|ipod/.test(uaLower)) device_type = 'mobile';
    else if (/ipad|tablet|android(?!.*mobile)/.test(uaLower)) device_type = 'tablet';

    let browser = 'other';
    if (/edg/.test(uaLower)) browser = 'edge';
    else if (/chrome|crios/.test(uaLower)) browser = 'chrome';
    else if (/safari/.test(uaLower)) browser = 'safari';
    else if (/firefox/.test(uaLower)) browser = 'firefox';

    let os = 'other';
    if (/windows/.test(uaLower)) os = 'windows';
    else if (/mac os|macintosh|iphone|ipad/.test(uaLower)) os = 'macos';
    else if (/android/.test(uaLower)) os = 'android';
    else if (/linux/.test(uaLower)) os = 'linux';

    return { device_type, browser, os };
}

// Keep public analytics ingestion limited to storefront measurement fields.
const SOURCES = new Set(['google', 'instagram', 'facebook', 'tiktok', 'whatsapp', 'email', 'bing', 'direto']);
const MEDIA = new Set(['organic', 'social', 'referral', 'email', 'cpc', 'paid', 'none']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Existing column stores the session key plus a browser key, both random.
// Legacy rows retain their original session-based visitor estimate.
const EVENT_SESSION_ID = /^s_[0-9a-f-]{36}(?:\.v_[0-9a-f-]{36})?$/i;
const VISITOR_SQL = "COALESCE(NULLIF(split_part(anonymous_session_id, '.', 2), ''), NULLIF(anonymous_session_id, ''))";

function normalizePage(page) {
    if (typeof page !== 'string') return null;
    if (page === '/' || /^\/(loja|novidades|sacola|sobre|contato|colecoes|favoritos|monte-seu-look|checkout|cadastro|trocas-e-devolucoes|politica-de-privacidade|termos-de-uso|politica-de-entrega)\/?$/.test(page)) return page;
    if (/^\/produto\/[a-zA-Z0-9-]{1,100}\/?$/.test(page)) return page;
    return null;
}

async function insertEvent(req, evt) {
    if (!evt || typeof evt !== 'object' || !ALLOWED_EVENTS.has(evt.event_name)) return false;
    const page = normalizePage(evt.page);
    const session = evt.session_id;
    if (!page || typeof session !== 'string' || !EVENT_SESSION_ID.test(session)) return false;
    const productId = typeof evt.product_id === 'string' && UUID.test(evt.product_id) ? evt.product_id : null;
    const source = SOURCES.has(evt.utm_source) ? evt.utm_source : 'direto';
    const medium = MEDIA.has(evt.utm_medium) ? evt.utm_medium : 'none';
    const campaign = typeof evt.utm_campaign === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(evt.utm_campaign) ? evt.utm_campaign : null;
    const ua = parseUserAgent(req.headers['user-agent']);

    await pool.query(
        `INSERT INTO analytics_events
            (anonymous_session_id, event_name, page, product_id,
             source, medium, campaign, device_type, browser, os)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [session, evt.event_name, page, productId, source, medium, campaign, ua.device_type, ua.browser, ua.os]
    );
    return true;
}

// ─── POST /api/analytics/events (public insert-only) ─────────────
// Accepts either a single event object or a batch: { events: [...] }
router.post('/analytics/events', analyticsLimiter, async (req, res, next) => {
    try {
        const events = req.body?.events || [req.body];

        if (!Array.isArray(events) || events.length === 0) {
            return res.status(400).json({ error: 'Nenhum evento enviado' });
        }

        // Cap batch size to prevent abuse
        const batch = events.slice(0, 20);

        let accepted = 0;
        for (const evt of batch) {
            if (await insertEvent(req, evt)) accepted++;
        }
        if (!accepted) return res.status(400).json({ error: 'Nenhum evento válido' });
        res.status(201).json({ ok: true, accepted });
    } catch (err) { next(err); }
});

// ═════════════════════════════════════════════════════════════════
// ADMIN ANALYTICS ENDPOINTS (read-only, admin only)
// ═════════════════════════════════════════════════════════════════

// ─── Helper: date range from period ───────────────────────────────
function getDateRange(period, customStart, customEnd) {
    const now = new Date();
    let start;
    switch (period) {
        case 'today': start = new Date(now.getFullYear(), now.getMonth(), now.getDate()); break;
        case 'yesterday':
            start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
            return { start, end: new Date(now.getFullYear(), now.getMonth(), now.getDate()) };
        case '7d': start = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000); break;
        case '30d': start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000); break;
        case 'this_month': start = new Date(now.getFullYear(), now.getMonth(), 1); break;
        case 'last_month': return { start: new Date(now.getFullYear(), now.getMonth() - 1, 1), end: new Date(now.getFullYear(), now.getMonth(), 1) };
        case 'custom': start = customStart ? new Date(customStart) : new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
            return { start, end: customEnd ? new Date(new Date(customEnd).getTime() + 86400000) : now };
        default: start = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    }
    return { start, end: now };
}

async function getOperationalDateRange(period, customStart, customEnd) {
    const range = getDateRange(period, customStart, customEnd);
    if (!Number.isFinite(range.start.getTime()) || !Number.isFinite(range.end.getTime())) {
        throw Object.assign(new Error('Período inválido'), { status: 400 });
    }
    const { rows } = await pool.query("SELECT value FROM settings WHERE key = 'operational_start'");
    const launchStart = rows.length ? parseOperationalStart(rows[0].value) : null;
    const boundedStart = launchStart && range.start < launchStart ? launchStart : range.start;
    return { start: boundedStart > range.end ? range.end : boundedStart, end: range.end, launchStart };
}

const PAID_REVENUE_SQL = `SELECT COALESCE(SUM(o.total - COALESCE(r.refunded, 0)), 0) AS revenue
    FROM orders o LEFT JOIN LATERAL (
        SELECT SUM(amount) AS refunded FROM order_refunds
        WHERE order_id = o.id AND status = 'processed'
    ) r ON true
    WHERE o.paid_at >= $1 AND o.paid_at < $2 AND o.created_at >= $3
      AND o.payment_status IN ('approved', 'partially_refunded', 'refunded')`;

// ─── GET /api/analytics/overview ──────────────────────────────────
router.get('/analytics/overview', auth, requireAdmin, async (req, res, next) => {
    try {
        const { period = '7d', start: customStart, end: customEnd } = req.query;
        const { start, end, launchStart } = await getOperationalDateRange(period, customStart, customEnd);

        // Exclude admin/internal pages from analytics
        const pageExclude = `AND page NOT LIKE '/admin%' AND page NOT LIKE '/login%' AND page NOT LIKE '/api%' AND page NOT LIKE '/preview%' AND page NOT LIKE '/health%'`;
        const baseQuery = `WHERE created_at >= $1 AND created_at < $2 ${pageExclude}`;
        const params = [start, end];

        const [visitors, sessions, pageViews, signUps, productViews, cartAdds, checkouts, orders, revenue, convertedSessions] = await Promise.all([
            pool.query(`SELECT COUNT(DISTINCT ${VISITOR_SQL}) as cnt FROM analytics_events ${baseQuery}`, params),
            pool.query(`SELECT COUNT(DISTINCT anonymous_session_id) as cnt FROM analytics_events ${baseQuery} AND anonymous_session_id <> ''`, params),
            pool.query(`SELECT COUNT(*) as cnt FROM analytics_events ${baseQuery} AND event_name = 'page_view'`, params),
            pool.query(`SELECT COUNT(*) as cnt FROM analytics_events ${baseQuery} AND event_name = 'sign_up'`, params),
            pool.query(`SELECT COUNT(*) as cnt FROM analytics_events ${baseQuery} AND event_name = 'product_view'`, params),
            pool.query(`SELECT COUNT(*) as cnt FROM analytics_events ${baseQuery} AND event_name = 'add_to_cart'`, params),
            pool.query(`SELECT COUNT(*) as cnt FROM analytics_events ${baseQuery} AND event_name = 'begin_checkout'`, params),
            pool.query(`SELECT COUNT(*) as cnt FROM analytics_events ${baseQuery} AND event_name = 'order_created'`, params),
            pool.query(PAID_REVENUE_SQL, [...params, launchStart || new Date(0)]),
            pool.query(`SELECT COUNT(DISTINCT anonymous_session_id) as cnt FROM analytics_events ${baseQuery} AND anonymous_session_id <> '' AND event_name = 'order_created'`, params),
        ]);

        // Previous period for comparison
        const duration = end.getTime() - start.getTime();
        const rawPrevStart = new Date(start.getTime() - duration);
        const prevStart = launchStart && rawPrevStart < launchStart ? launchStart : rawPrevStart;
        const prevEnd = start;
        const prevParams = [prevStart, prevEnd];
        const prevBaseQuery = `WHERE created_at >= $1 AND created_at < $2 ${pageExclude}`;

        const [prevVisitors, prevOrders, prevRevenue, prevCartAdds, prevCheckouts, prevSignups, prevPageViews, prevSessions] = await Promise.all([
            pool.query(`SELECT COUNT(DISTINCT ${VISITOR_SQL}) as cnt FROM analytics_events ${prevBaseQuery}`, prevParams),
            pool.query(`SELECT COUNT(*) as cnt FROM analytics_events ${prevBaseQuery} AND event_name = 'order_created'`, prevParams),
            pool.query(PAID_REVENUE_SQL, [...prevParams, launchStart || new Date(0)]),
            pool.query(`SELECT COUNT(*) as cnt FROM analytics_events ${prevBaseQuery} AND event_name = 'add_to_cart'`, prevParams),
            pool.query(`SELECT COUNT(*) as cnt FROM analytics_events ${prevBaseQuery} AND event_name = 'begin_checkout'`, prevParams),
            pool.query(`SELECT COUNT(*) as cnt FROM analytics_events ${prevBaseQuery} AND event_name = 'sign_up'`, prevParams),
            pool.query(`SELECT COUNT(*) as cnt FROM analytics_events ${prevBaseQuery} AND event_name = 'page_view'`, prevParams),
            pool.query(`SELECT COUNT(DISTINCT anonymous_session_id) as cnt FROM analytics_events ${prevBaseQuery} AND anonymous_session_id <> ''`, prevParams),
        ]);

        const visitorCount = parseInt(visitors.rows[0].cnt);
        const orderCount = parseInt(orders.rows[0].cnt);
        const checkoutCount = parseInt(checkouts.rows[0].cnt);
        const revenueVal = parseFloat(revenue.rows[0].revenue);
        const prevVisitorCount = parseInt(prevVisitors.rows[0].cnt);
        const prevOrderCount = parseInt(prevOrders.rows[0].cnt);
        const prevRevenueVal = parseFloat(prevRevenue.rows[0].revenue);

        const calcChange = (curr, prev) => prev > 0 ? (((curr - prev) / prev) * 100).toFixed(1) : (curr > 0 ? '100.0' : '0.0');

        res.json({
            visitors: visitorCount,
            sessions: parseInt(sessions.rows[0].cnt),
            page_views: parseInt(pageViews.rows[0].cnt),
            new_signups: parseInt(signUps.rows[0].cnt),
            product_views: parseInt(productViews.rows[0].cnt),
            cart_adds: parseInt(cartAdds.rows[0].cnt),
            checkouts_started: checkoutCount,
            orders: orderCount,
            revenue: revenueVal,
            conversion_rate: Number(sessions.rows[0].cnt) > 0 ? ((parseInt(convertedSessions.rows[0].cnt) / Number(sessions.rows[0].cnt)) * 100).toFixed(2) : '0.00',
            // Comparison with previous period
            comparison: {
                visitors: { current: visitorCount, previous: prevVisitorCount, change: calcChange(visitorCount, prevVisitorCount) },
                sessions: { current: parseInt(sessions.rows[0].cnt), previous: parseInt(prevSessions.rows[0].cnt), change: calcChange(parseInt(sessions.rows[0].cnt), parseInt(prevSessions.rows[0].cnt)) },
                page_views: { current: parseInt(pageViews.rows[0].cnt), previous: parseInt(prevPageViews.rows[0].cnt), change: calcChange(parseInt(pageViews.rows[0].cnt), parseInt(prevPageViews.rows[0].cnt)) },
                new_signups: { current: parseInt(signUps.rows[0].cnt), previous: parseInt(prevSignups.rows[0].cnt), change: calcChange(parseInt(signUps.rows[0].cnt), parseInt(prevSignups.rows[0].cnt)) },
                cart_adds: { current: parseInt(cartAdds.rows[0].cnt), previous: parseInt(prevCartAdds.rows[0].cnt), change: calcChange(parseInt(cartAdds.rows[0].cnt), parseInt(prevCartAdds.rows[0].cnt)) },
                checkouts: { current: checkoutCount, previous: parseInt(prevCheckouts.rows[0].cnt), change: calcChange(checkoutCount, parseInt(prevCheckouts.rows[0].cnt)) },
                orders: { current: orderCount, previous: prevOrderCount, change: calcChange(orderCount, prevOrderCount) },
                revenue: { current: revenueVal, previous: prevRevenueVal, change: calcChange(revenueVal, prevRevenueVal) },
            },
        });
    } catch (err) { next(err); }
});

// ─── GET /api/analytics/sources ───────────────────────────────────
router.get('/analytics/sources', auth, requireAdmin, async (req, res, next) => {
    try {
        const { period = '7d', start: customStart, end: customEnd } = req.query;
        const { start, end } = await getOperationalDateRange(period, customStart, customEnd);
        const { rows } = await pool.query(
            `SELECT COALESCE(source, 'direto') as source, COUNT(DISTINCT ${VISITOR_SQL}) as visitors
             FROM analytics_events WHERE created_at >= $1 AND created_at < $2
             GROUP BY source ORDER BY visitors DESC`,
            [start, end]
        );
        res.json(rows);
    } catch (err) { next(err); }
});

// ─── GET /api/analytics/devices ────────────────────────────────────
router.get('/analytics/devices', auth, requireAdmin, async (req, res, next) => {
    try {
        const { period = '7d', start: customStart, end: customEnd } = req.query;
        const { start, end } = await getOperationalDateRange(period, customStart, customEnd);
        const { rows } = await pool.query(
            `SELECT device_type, browser, os, COUNT(DISTINCT ${VISITOR_SQL}) as visitors
             FROM analytics_events WHERE created_at >= $1 AND created_at < $2
             GROUP BY device_type, browser, os ORDER BY visitors DESC`,
            [start, end]
        );
        res.json(rows);
    } catch (err) { next(err); }
});

// ─── GET /api/analytics/pages ─────────────────────────────────────
// Excludes admin/internal pages from results
router.get('/analytics/pages', auth, requireAdmin, async (req, res, next) => {
    try {
        const { period = '7d', start: customStart, end: customEnd } = req.query;
        const { start, end } = await getOperationalDateRange(period, customStart, customEnd);
        const { rows } = await pool.query(
            `SELECT page, COUNT(*) as views, COUNT(DISTINCT ${VISITOR_SQL}) as unique_visitors
             FROM analytics_events
             WHERE created_at >= $1 AND created_at < $2 AND event_name = 'page_view'
               AND page NOT LIKE '/admin%'
               AND page NOT LIKE '/login%'
               AND page NOT LIKE '/preview%'
               AND page NOT LIKE '/health%'
               AND page NOT LIKE '/api%'
               AND page NOT LIKE '/reset-password%'
               AND page NOT LIKE '/esqueci%'
               AND page NOT LIKE '/cadastro%'
             GROUP BY page ORDER BY views DESC LIMIT 20`,
            [start, end]
        );
        res.json(rows);
    } catch (err) { next(err); }
});

// ─── GET /api/analytics/campaigns ──────────────────────────────────
router.get('/analytics/campaigns', auth, requireAdmin, async (req, res, next) => {
    try {
        const { period = '7d', start: customStart, end: customEnd } = req.query;
        const { start, end } = await getOperationalDateRange(period, customStart, customEnd);
        const { rows } = await pool.query(
            `SELECT
                COALESCE(NULLIF(campaign, ''), '(sem campanha)') as campaign,
                COALESCE(NULLIF(source, ''), 'direto') as source,
                COUNT(DISTINCT anonymous_session_id) as sessions,
                COUNT(*) FILTER (WHERE event_name = 'add_to_cart') as add_to_cart,
                COUNT(*) FILTER (WHERE event_name = 'begin_checkout') as checkouts,
                COUNT(*) FILTER (WHERE event_name = 'order_created') as orders
             FROM analytics_events
             WHERE created_at >= $1 AND created_at < $2
               AND page NOT LIKE '/admin%' AND page NOT LIKE '/login%' AND page NOT LIKE '/api%'
             GROUP BY campaign, source
             ORDER BY sessions DESC LIMIT 20`,
            [start, end]
        );
        // Orders do not retain campaign attribution. Do not assign the store's
        // entire revenue to every campaign.
        const result = rows.map(r => ({ ...r, revenue: null,
            conversion: r.sessions > 0 ? ((r.orders / r.sessions) * 100).toFixed(2) : '0.00' }));
        res.json(result);
    } catch (err) { next(err); }
});

// ─── GET /api/analytics/customers ──────────────────────────────────
router.get('/analytics/customers', auth, requireAdmin, async (req, res, next) => {
    try {
        const { period = '7d', start: customStart, end: customEnd } = req.query;
        const { start, end } = await getOperationalDateRange(period, customStart, customEnd);

        const [total, newInPeriod, recurring, buyers, nonBuyers, avgTicket] = await Promise.all([
            pool.query('SELECT COUNT(*) as cnt FROM profiles WHERE role = $1 AND created_at >= $2 AND created_at < $3', ['customer', start, end]),
            pool.query('SELECT COUNT(*) as cnt FROM profiles WHERE role = $1 AND created_at >= $2 AND created_at < $3', ['customer', start, end]),
            pool.query(`SELECT user_id FROM orders WHERE user_id IS NOT NULL AND paid_at IS NOT NULL
                AND payment_status IN ('approved','partially_refunded','refunded') AND created_at >= $1 AND created_at < $2
                GROUP BY user_id HAVING COUNT(*) > 1`, [start, end]),
            pool.query(`SELECT COUNT(DISTINCT user_id) as cnt FROM orders WHERE paid_at IS NOT NULL
                AND payment_status IN ('approved','partially_refunded','refunded') AND created_at >= $1 AND created_at < $2`, [start, end]),
            pool.query(`SELECT COUNT(*) as cnt FROM profiles p WHERE role = 'customer' AND created_at >= $1 AND created_at < $2
                AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.user_id = p.id AND o.paid_at IS NOT NULL)`, [start, end]),
            pool.query(`SELECT COALESCE(AVG(total), 0) as avg FROM orders WHERE paid_at IS NOT NULL AND payment_status IN ('approved','partially_refunded','refunded')
                AND created_at >= $1 AND created_at < $2`, [start, end]),
        ]);

        // Customer growth over time (daily)
        const growth = await pool.query(
            `SELECT DATE(created_at) as date, COUNT(*) as new_customers
             FROM profiles WHERE role = 'customer' AND created_at >= $1 AND created_at < $2
             GROUP BY DATE(created_at) ORDER BY date`,
            [start, end]
        );

        res.json({
            total_customers: parseInt(total.rows[0].cnt),
            new_in_period: parseInt(newInPeriod.rows[0].cnt),
            recurring_customers: recurring.rows.length,
            buyers_in_period: parseInt(buyers.rows[0].cnt),
            non_buyers: parseInt(nonBuyers.rows[0].cnt),
            avg_ticket: parseFloat(avgTicket.rows[0].avg),
            growth: growth.rows,
        });
    } catch (err) { next(err); }
});

// ─── GET /api/analytics/geo ────────────────────────────────────────
router.get('/analytics/geo', auth, requireAdmin, async (req, res, next) => {
    try {
        const { period = '7d', start: customStart, end: customEnd } = req.query;
        const { start, end } = await getOperationalDateRange(period, customStart, customEnd);

        // Since we don't store geo on analytics_events, return empty for now
        // This can be extended when geo is captured
        res.json({ top_cities: [], top_states: [], top_countries: [] });
    } catch (err) { next(err); }
});

// ─── GET /api/analytics/funnel ────────────────────────────────────
router.get('/analytics/funnel', auth, requireAdmin, async (req, res, next) => {
    try {
        const { period = '7d', start: customStart, end: customEnd } = req.query;
        const { start, end } = await getOperationalDateRange(period, customStart, customEnd);
        const { rows } = await pool.query(
            `SELECT event_name, COUNT(DISTINCT ${VISITOR_SQL}) as unique_users
             FROM analytics_events WHERE created_at >= $1 AND created_at < $2
               AND event_name IN ('page_view','product_view','add_to_cart','begin_checkout','sign_up','order_created')
             GROUP BY event_name ORDER BY MIN(created_at)`,
            [start, end]
        );
        res.json(rows);
    } catch (err) { next(err); }
});

// ─── GET /api/analytics/products ──────────────────────────────────
router.get('/analytics/products', auth, requireAdmin, async (req, res, next) => {
    try {
        const { period = '7d', start: customStart, end: customEnd } = req.query;
        const { start, end } = await getOperationalDateRange(period, customStart, customEnd);
        const [viewed, cartAdded] = await Promise.all([
            pool.query(
                `SELECT ae.product_id, p.name, COUNT(*) as views
                 FROM analytics_events ae LEFT JOIN products p ON ae.product_id = p.id
                 WHERE ae.created_at >= $1 AND ae.created_at < $2 AND ae.event_name = 'product_view'
                 GROUP BY ae.product_id, p.name ORDER BY views DESC LIMIT 10`,
                [start, end]
            ),
            pool.query(
                `SELECT ae.product_id, p.name, COUNT(*) as adds
                 FROM analytics_events ae LEFT JOIN products p ON ae.product_id = p.id
                 WHERE ae.created_at >= $1 AND ae.created_at < $2 AND ae.event_name = 'add_to_cart'
                 GROUP BY ae.product_id, p.name ORDER BY adds DESC LIMIT 10`,
                [start, end]
            ),
        ]);
        res.json({ most_viewed: viewed.rows, most_added_to_cart: cartAdded.rows });
    } catch (err) { next(err); }
});

export default router;
