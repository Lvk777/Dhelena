import React, { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatBRL, stockFor } from "@/data/products";
import SearchableSelect from "./SearchableSelect";

const methods = { pix: "Pix", dinheiro: "Dinheiro", credito: "Cartão de crédito", debito: "Cartão de débito" };
const money = cents => formatBRL(Number(cents) / 100);
const cents = amount => Math.round(Number(amount) * 100);
const customerType = customer => customer.source === "Presencial" ? "manual" : "online";
const selectClass = "w-full h-10 border border-input bg-background px-3 text-sm";
const keyOf = row => JSON.stringify([row.productId, row.colorId, row.size]);

function Panel({ title, description, busy, close, children }) {
    return <Dialog.Root open onOpenChange={open => { if (!open && !busy) close(); }}>
        <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
            <Dialog.Content className="fixed z-50 left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[calc(100%-2rem)] max-w-2xl max-h-[90dvh] overflow-y-auto border border-border bg-background p-5 sm:p-6 shadow-lg">
                <div className="mb-4 space-y-2">
                    <Dialog.Title className="font-heading text-xl">{title}</Dialog.Title>
                    <Dialog.Description className="text-sm text-muted-foreground">{description}</Dialog.Description>
                </div>
                {children}
            </Dialog.Content>
        </Dialog.Portal>
    </Dialog.Root>;
}

export function PhysicalSaleForm({ customer, close, onSaved }) {
    const [products, setProducts] = useState([]);
    const [loading, setLoading] = useState(true);
    const [catalogError, setCatalogError] = useState("");
    const [productId, setProduct] = useState("");
    const [colorId, setColor] = useState("");
    const [size, setSize] = useState("");
    const [qty, setQty] = useState("1");
    const [items, setItems] = useState([]);
    const [discount, setDiscount] = useState("0");
    const [method, setMethod] = useState("pix");
    const [paid, setPaid] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const [retryPayload, setRetryPayload] = useState(null);
    const [id] = useState(() => crypto.randomUUID());
    const guard = useRef(false);
    const loadVersion = useRef(0);
    async function load() {
        const version = ++loadVersion.current;
        setLoading(true); setCatalogError("");
        try {
            const all = [];
            for (let page = 1; ; page++) {
                const records = await base44.entities.Product.list("name", 200, page);
                if (!Array.isArray(records)) throw new Error("Catálogo indisponível.");
                all.push(...records);
                if (records.length < 200) break;
                if (page >= 100) throw new Error("Catálogo excede o limite da consulta.");
            }
            if (version === loadVersion.current) setProducts(all.filter(p => p.status === "published" && !p.historical_only));
        } catch (e) {
            if (version === loadVersion.current) setCatalogError(e.message || "Não foi possível carregar os produtos.");
        } finally { if (version === loadVersion.current) setLoading(false); }
    }
    useEffect(() => { load(); return () => { loadVersion.current++; }; }, []);
    const product = products.find(p => p.id === productId);
    const colors = product?.colors || [];
    const sizes = product?.sizes?.length ? product.sizes : ["Único"];
    const current = { productId, colorId, size };
    const already = items.find(i => keyOf(i) === keyOf(current))?.qty || 0;
    const available = product && colorId && size ? stockFor(product, colorId, size) - already : 0;
    const subtotal = items.reduce((sum, row) => sum + row.qty * row.expected_unit_cents, 0);
    const discountCents = cents(discount);
    const total = subtotal - discountCents;
    const locked = saving || !!retryPayload;
    function add() {
        const q = Number(qty), unit = cents(product?.sale_price || product?.price);
        if (!product || !colorId || !size || !Number.isInteger(q) || q < 1 || q > Math.min(available, 1000 - already) || !Number.isSafeInteger(unit) || unit <= 0) {
            setError("Selecione uma variação disponível e uma quantidade válida."); return;
        }
        setError("");
        setItems(prev => {
            const match = prev.find(i => keyOf(i) === keyOf(current));
            return match ? prev.map(i => i === match ? { ...i, qty: i.qty + q } : i)
                : [...prev, { ...current, qty: q, expected_unit_cents: unit, name: product.name, colorName: colors.find(c => c.id === colorId)?.name || colorId }];
        });
        setQty("1");
    }
    async function submit(event) {
        event.preventDefault();
        if (guard.current) return;
        if (!retryPayload && (!items.length || !paid || !Number.isSafeInteger(discountCents) || discountCents < 0 || total <= 0)) {
            setError("Confira os produtos, o desconto e o pagamento recebido."); return;
        }
        guard.current = true; setSaving(true); setError("");
        const payload = retryPayload || { id, customer_id: customer.id, customer_type: customerType(customer), payment_method: method,
            payment_received: true, discount_cents: discountCents, expected_total_cents: total,
            items: items.map(({ productId, colorId, size, qty, expected_unit_cents }) => ({ productId, colorId, size, qty, expected_unit_cents })) };
        try {
            const result = await base44.custom.createPhysicalSale(payload);
            if (!result?.id) throw new Error("Resposta não confirmada.");
            onSaved(result);
        } catch (e) {
            // An uncertain response may mean the sale was committed. Retry the identical key and data.
            if (e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429 && !retryPayload) {
                setRetryPayload(null);
                setError(e.message || "Confira a venda e tente novamente.");
            } else {
                setRetryPayload(payload);
                setError("Não foi possível confirmar o resultado. Tente novamente com os mesmos dados ou consulte o histórico antes de registrar outra venda.");
            }
        } finally { guard.current = false; setSaving(false); }
    }
    return <Panel title="Registrar venda presencial" description={customer.full_name || customer.email || "Cliente"} busy={saving} close={close}>
        <form onSubmit={submit} className="space-y-4">
            <fieldset disabled={locked} className="space-y-3">
                <div className="flex items-center justify-between gap-2"><h3 className="font-medium">Produtos</h3><Button type="button" size="sm" variant="outline" disabled={loading} onClick={() => { setItems([]); setProduct(""); setColor(""); setSize(""); load(); }}>Atualizar catálogo e limpar seleção</Button></div>
                {loading && <p role="status" className="text-sm">Carregando catálogo...</p>}
                {catalogError && <p role="alert" className="text-sm text-destructive">{catalogError}</p>}
                <SearchableSelect label="Produto" placeholder="Digite o nome ou SKU do produto"
                    value={productId} disabled={locked || loading || !!catalogError}
                    onChange={id => { setProduct(id); setColor(""); setSize(""); }}
                    options={products.map(p => ({value:p.id,label:p.name + " — " + formatBRL(p.sale_price || p.price),
                        detail:[p.sku ? "SKU: " + p.sku : null,(p.colors || []).map(c=>c.name).join(", ")].filter(Boolean).join(" · "),
                        search:[p.sku,p.category,...(p.colors || []).map(c=>c.name)].filter(Boolean).join(" ")}))}
                    emptyText="Nenhum produto encontrado." />
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    <label className="text-sm space-y-1">Cor<select aria-label="Cor" className={selectClass} value={colorId} onChange={e => { setColor(e.target.value); setSize(""); }} disabled={!product}><option value="">Selecione</option>{colors.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
                    <label className="text-sm space-y-1">Tamanho<select aria-label="Tamanho" className={selectClass} value={size} onChange={e => setSize(e.target.value)} disabled={!colorId}><option value="">Selecione</option>{sizes.map(s => <option key={s} value={s}>{s} ({stockFor(product, colorId, s)} disp.)</option>)}</select></label>
                    <label className="text-sm space-y-1">Quantidade<Input aria-label="Quantidade" type="number" min="1" max={Math.max(1, Math.min(available, 1000 - already))} value={qty} onChange={e => setQty(e.target.value)} /></label>
                </div>
                <div className="flex items-center justify-between"><p className="text-xs text-muted-foreground">{size && colorId ? Math.max(0, available) + " unidade(s) restante(s)" : "Selecione cor e tamanho."}</p><Button type="button" variant="outline" disabled={loading || !size || available < 1 || !!catalogError} onClick={add}>Adicionar produto</Button></div>
                {items.length > 0 && <div className="divide-y border-y">{items.map(row => <div key={keyOf(row)} className="flex items-center gap-3 py-3 text-sm">
                    <div className="flex-1"><p className="font-medium">{row.name}</p><p className="text-xs text-muted-foreground">{row.colorName} · {row.size} · {row.qty} un. × {money(row.expected_unit_cents)}</p></div>
                    <span>{money(row.expected_unit_cents * row.qty)}</span><Button variant="ghost" size="sm" type="button" onClick={() => setItems(prev => prev.filter(i => keyOf(i) !== keyOf(row)))}>Remover</Button>
                </div>)}</div>}
                <div className="grid sm:grid-cols-2 gap-3">
                    <label className="text-sm space-y-1">Desconto (R$)<Input type="number" min="0" step="0.01" value={discount} onChange={e => setDiscount(e.target.value)} /></label>
                    <label className="text-sm space-y-1">Forma de pagamento<select className={selectClass} value={method} onChange={e => setMethod(e.target.value)}>{Object.entries(methods).map(([v, label]) => <option value={v} key={v}>{label}</option>)}</select></label>
                </div>
                <div className="bg-muted/40 p-3 text-sm space-y-1"><p>Subtotal: {money(subtotal)}</p><p>Desconto: {money(discountCents)}</p><p className="font-medium text-lg">Total: {money(total)}</p></div>
                <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={paid} onChange={e => setPaid(e.target.checked)} className="mt-1"/> Confirmo que recebi o pagamento fora da loja online.</label>
            </fieldset>
            <p className="text-xs text-muted-foreground">A confirmação baixa o estoque da loja. Não gera cobrança, frete ou nota fiscal automaticamente.</p>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <div className="flex justify-end gap-2 flex-wrap"><Button type="button" variant="outline" disabled={saving} onClick={close}>{retryPayload ? "Fechar e consultar histórico" : "Cancelar"}</Button><Button type="submit" disabled={saving || (!retryPayload && (loading || !!catalogError || !items.length || !paid || total <= 0 || discountCents < 0))}>{saving ? "Registrando..." : retryPayload ? "Confirmar resultado novamente" : "Confirmar venda e baixar estoque"}</Button></div>
        </form>
    </Panel>;
}

export function PhysicalSalesHistory({ customer, close }) {
    const [data, setData] = useState(null);
    const [page, setPage] = useState(1);
    const [error, setError] = useState("");
    const [cancel, setCancel] = useState(null);
    const [reason, setReason] = useState("");
    const [restore, setRestore] = useState("");
    const [refund, setRefund] = useState(false);
    const [busy, setBusy] = useState(false);
    const sequence = useRef(0);
    const guard = useRef(false);
    async function load() {
        const v = ++sequence.current; setError(""); setData(null);
        try {
            const result = await base44.custom.physicalSales({ customerId: customer?.id, customerType: customer ? customerType(customer) : "", page });
            if (v === sequence.current) setData(result);
        } catch (e) { if (v === sequence.current) setError(e.message || "Não foi possível carregar o histórico."); }
    }
    useEffect(() => { load(); return () => { sequence.current++; }; }, [page, customer?.id]);
    async function submit(e) {
        e.preventDefault(); if (guard.current || !refund || !restore || reason.trim().length < 5) return;
        guard.current = true; setBusy(true); setError("");
        try {
            await base44.custom.cancelPhysicalSale(cancel.id, { reason, restore_stock: restore === "yes", refund_confirmed: true });
            setCancel(null); await load();
        } catch (err) { setError(err.message || "Não foi possível confirmar o cancelamento; consulte o histórico."); }
        finally { guard.current = false; setBusy(false); }
    }
    return <Panel title="Histórico de vendas presenciais" description={customer ? (customer.full_name || customer.email || "Cliente") : "Vendas e cancelamentos registrados no painel."} close={close} busy={busy}>
        {error && <p role="alert" className="text-sm text-destructive mb-3">{error}</p>}
        {cancel ? <form onSubmit={submit} className="space-y-3">
            <p className="font-medium">Cancelar venda de {money(cancel.total_cents)}</p>
            <label className="block text-sm">Motivo do cancelamento<Input value={reason} onChange={e => setReason(e.target.value)} required minLength={5} maxLength={500} disabled={busy}/></label>
            <fieldset className="space-y-2 text-sm" disabled={busy}><legend>O produto voltou ao estoque físico?</legend>
                <label className="flex gap-2"><input type="radio" name="restore" value="yes" checked={restore === "yes"} onChange={e => setRestore(e.target.value)}/> Sim, repor as unidades vendidas.</label>
                <label className="flex gap-2"><input type="radio" name="restore" value="no" checked={restore === "no"} onChange={e => setRestore(e.target.value)}/> Não, manter o estoque como está.</label>
                <label className="flex gap-2"><input type="checkbox" checked={refund} onChange={e => setRefund(e.target.checked)}/> Confirmo que o reembolso foi resolvido fora do site.</label>
            </fieldset>
            <div className="flex gap-2 justify-end"><Button type="button" variant="outline" disabled={busy} onClick={() => { setCancel(null); setError(""); }}>Voltar</Button><Button type="submit" variant="destructive" disabled={busy || !refund || !restore || reason.trim().length < 5}>Confirmar cancelamento</Button></div>
        </form> : <>
            <div className="flex justify-end mb-3"><Button variant="outline" size="sm" onClick={load}>Atualizar</Button></div>
            {!data && !error && <p role="status">Carregando vendas...</p>}
            {data && <><div className="flex flex-wrap gap-4 text-sm bg-muted/40 p-3 mb-3"><span>{data.confirmed} venda(s) confirmada(s)</span><span>Total líquido de cancelamentos: <strong>{money(data.revenue_cents)}</strong></span></div>
                {!data.sales.length && <p className="text-sm text-muted-foreground">Nenhuma venda presencial registrada.</p>}
                <div className="divide-y">{data.sales.map(s => <article key={s.id} className="py-4 space-y-2 text-sm">
                    <div className="flex flex-wrap justify-between gap-2"><strong>{s.customer_name}</strong><span className={s.cancelled_at ? "text-destructive" : "text-green-700 dark:text-green-400"}>{s.cancelled_at ? "Cancelada" : "Confirmada"}</span></div>
                    <p className="text-xs text-muted-foreground">{new Date(s.created_at).toLocaleString("pt-BR")} · {methods[s.payment_method]} · {s.id.slice(0, 8)}</p>
                    {s.items.map((i, n) => <p key={n}>{i.quantity} × {i.product_name} · {i.color_name} / {i.size} — {money(i.unit_cents * i.quantity)}</p>)}
                    <p>Desconto: {money(s.discount_cents)} · <strong>Total: {money(s.total_cents)}</strong></p>
                    {s.cancelled_at ? <p className="text-xs text-muted-foreground">Motivo: {s.cancel_reason} · Estoque {s.stock_restored ? "reposto" : "não reposto"}</p> : <Button type="button" size="sm" variant="outline" onClick={() => { setCancel(s); setReason(""); setRestore(""); setRefund(false); setError(""); }}>Cancelar venda</Button>}
                </article>)}</div>
                {data.count > 50 && <div className="flex justify-between items-center mt-3"><Button disabled={page === 1} onClick={() => setPage(p => p-1)}>Anterior</Button><span>Página {page}</span><Button disabled={page*50 >= data.count} onClick={() => setPage(p => p+1)}>Próxima</Button></div>}
            </>}
            <div className="mt-4 flex justify-end"><Button variant="outline" onClick={close}>Fechar</Button></div>
        </>}
    </Panel>;
}
