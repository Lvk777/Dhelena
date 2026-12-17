// ─── Analytics tracking client ─────────────────────────────────────
// Lightweight frontend tracker that sends events to /api/analytics/events
// Optional tracker; activation requires an explicit privacy-reviewed build opt-in.
import { resolveApiBase, apiUrl } from '../api/apiBase.js';

const API_BASE = resolveApiBase(import.meta.env.VITE_API_URL, import.meta.env.PROD);
// No new collection is activated by publishing this preparation sprint.
const ENABLED = import.meta.env.VITE_ANALYTICS_ENABLED === 'true';

const SESSION_KEY = 'dh_analytics_session_v2';
const VISITOR_KEY = 'dh_analytics_visitor_v2';
const SESSION_TIMEOUT = 30 * 60 * 1000;
const VISITOR_LIFETIME = 90 * 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREFERENCE_KEY = 'dh_analytics_disabled';
let disabledForPage = false;


export function analyticsAllowed() {
    if (!ENABLED || disabledForPage || Reflect.get(navigator, 'globalPrivacyControl') === true || navigator.doNotTrack === '1') return false;
    try { return localStorage.getItem(PREFERENCE_KEY) !== '1'; } catch { return false; }
}

export function setAnalyticsPreference(allowed) {
    disabledForPage = !allowed;
    try { localStorage.setItem(PREFERENCE_KEY, allowed ? '0' : '1'); } catch { /* storage blocked */ }
    if (!allowed) {
        queue = [];
        clearTimeout(flushTimer);
        flushTimer = null;
        lastPath = null;
        try {
            localStorage.removeItem(SESSION_KEY);
            localStorage.removeItem(VISITOR_KEY);
            sessionStorage.removeItem('dh_session_id');
        } catch { /* storage blocked */ }
    }
}

function publicPage(path) {
    if (path === '/' || /^\/(loja|novidades|sacola|sobre|contato|colecoes|favoritos|monte-seu-look|checkout|cadastro|trocas-e-devolucoes|politica-de-privacidade|termos-de-uso|politica-de-entrega)\/?$/.test(path)) return path;
    if (/^\/produto\/[a-zA-Z0-9-]{1,100}\/?$/.test(path)) return path;
    return null;
}
const ALLOWED_EVENTS = [
    'page_view', 'product_view', 'add_to_cart', 'remove_from_cart',
    'favorite', 'begin_checkout', 'sign_up', 'login', 'order_created', 'search',
];

function readRecord(key) {
    try { return JSON.parse(localStorage.getItem(key) || 'null'); }
    catch { return null; }
}

// Share identifiers across tabs on this origin. A session rotates after inactivity,
// whereas the random browser identifier expires after 90 days.
function getSessionId() {
    const now = Date.now();
    try {
        let visitor = readRecord(VISITOR_KEY);
        if (!visitor || !UUID.test(visitor.id) || !Number.isFinite(visitor.expiresAt) || visitor.expiresAt <= now) {
            visitor = { id: crypto.randomUUID(), expiresAt: now + VISITOR_LIFETIME };
            localStorage.setItem(VISITOR_KEY, JSON.stringify(visitor));
        }
        let session = readRecord(SESSION_KEY);
        if (!session || !UUID.test(session.id) || session.visitor !== visitor.id ||
            !Number.isFinite(session.lastActivity) || session.lastActivity > now ||
            now - session.lastActivity >= SESSION_TIMEOUT) {
            session = { id: crypto.randomUUID(), visitor: visitor.id, lastActivity: now };
        }
        session.lastActivity = now;
        localStorage.setItem(SESSION_KEY, JSON.stringify(session));
        return 's_' + session.id + '.v_' + visitor.id;
    } catch {
        // Do not substitute fingerprinting or IP tracking when storage is unavailable.
        return null;
    }
}

function parseUTM() {
    const params = new URLSearchParams(window.location.search);
    const source = (params.get('utm_source') || '').toLowerCase();
    const medium = (params.get('utm_medium') || '').toLowerCase();
    const campaign = params.get('utm_campaign') || '';
    const allowedSources = ['google', 'instagram', 'facebook', 'tiktok', 'whatsapp', 'email', 'bing', 'direto'];
    let referral = '';
    try {
        const host = new URL(document.referrer).hostname.toLowerCase();
        const match = allowedSources.find(name => host === name + '.com' || host.endsWith('.' + name + '.com') || host === name + '.com.br' || host.endsWith('.' + name + '.com.br'));
        if (match) referral = match;
        else if (host === 'wa.me') referral = 'whatsapp';
    } catch { /* direct visit */ }
    return {
        utm_source: allowedSources.includes(source) ? source : referral || 'direto',
        utm_medium: ['organic', 'social', 'referral', 'email', 'cpc', 'paid', 'none'].includes(medium) ? medium : 'none',
        utm_campaign: /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(campaign) ? campaign : '',
    };
}

let queue = [];
let flushTimer = null;

function flush() {
    if (!analyticsAllowed()) { queue = []; return; }
    if (queue.length === 0) return;
    const events = [...queue];
    queue = [];

    fetch(apiUrl(API_BASE, '/analytics/events'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ events }),
        keepalive: true,
    }).catch(() => {});
}

export function track(eventName, data = {}) {
    if (!ENABLED) return;
    if (!analyticsAllowed()) return;
    const page = publicPage(window.location.pathname);
    if (!page) return;
    if (!ALLOWED_EVENTS.includes(eventName)) return;

    const sessionId = getSessionId();
    if (!sessionId) return;
    const utm = parseUTM();
    queue.push({
        event_name: eventName,
        session_id: sessionId,
        page,
        ...utm,
        ...(typeof data.product_id === 'string' && /^[0-9a-f-]{36}$/i.test(data.product_id) ? { product_id: data.product_id } : {}),
    });

    // Batch events — flush every 3 seconds or immediately if 10+ events
    if (queue.length >= 10) {
        clearTimeout(flushTimer);
        flushTimer = null;
        flush();
    } else if (!flushTimer) {
        flushTimer = setTimeout(() => { flushTimer = null; flush(); }, 3000);
    }
}

// ─── Auto page view tracking ──────────────────────────────────────
let lastPath = null;
export function trackPageView() {
    const path = window.location.pathname;
    if (!analyticsAllowed() || path === lastPath) return;
    lastPath = path;
    track('page_view');
}

// ─── Flush on page unload ─────────────────────────────────────────
if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', flush);
}
