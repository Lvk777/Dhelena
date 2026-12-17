import React, { useState, useEffect, useRef, useCallback } from "react";
import { Link } from "react-router-dom";
import { Plus, Search, RefreshCw } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import * as Dialog from "@radix-ui/react-dialog";
import { PhysicalSaleForm, PhysicalSalesHistory } from "@/components/admin/PhysicalSalePanel";

const blank = () => ({ id: crypto.randomUUID(), full_name: "", email: "", phone: "" });

export default function Customers() {
    const [users, setUsers] = useState([]);
    const [manual, setManual] = useState([]);
    const [loading, setLoading] = useState(true);
    const [available, setAvailable] = useState(false);
    const [listError, setListError] = useState("");
    const [query, setQuery] = useState("");
    const [open, setOpen] = useState(false);
    const [form, setForm] = useState({ id: "", full_name: "", email: "", phone: "" });
    const [saving, setSaving] = useState(false);
    const [formError, setFormError] = useState("");
    const [notice, setNotice] = useState("");
    const [saleCustomer, setSaleCustomer] = useState(null);
    const [historyTarget, setHistoryTarget] = useState(null);
    const busy = useRef(false);
    const sequence = useRef(0);

    const refresh = useCallback(async () => {
        const request = ++sequence.current;
        setLoading(true);
        setListError("");
        const [online, offline] = await Promise.allSettled([
            base44.entities.User.list(),
            base44.entities.ManualCustomer.list(),
        ]);
        if (request !== sequence.current) return;
        const onlineOk = online.status === "fulfilled" && Array.isArray(online.value);
        const offlineOk = offline.status === "fulfilled" && Array.isArray(offline.value);
        if (onlineOk) setUsers(online.value.filter(u => u.role !== "admin"));
        if (offlineOk) setManual(offline.value);
        setAvailable(onlineOk && offlineOk);
        if (!onlineOk || !offlineOk) setListError("Não foi possível carregar todos os clientes. Atualize a lista para tentar novamente.");
        setLoading(false);
    }, []);

    useEffect(() => {
        refresh();
        return () => { sequence.current++; };
    }, [refresh]);

    const customers = [
        ...users.map(u => ({ ...u, source: "Loja online" })),
        ...manual.map(u => ({ ...u, source: "Presencial" })),
    ].sort((a, b) => String(b.created_date || "").localeCompare(String(a.created_date || "")));
    const clean = value => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const term = clean(query.trim());
    const visible = customers.filter(u => [u.full_name, u.email, u.phone, u.source].some(v => clean(v).includes(term))
        || (/^\d{3,}$/.test(term) && String(u.phone || "").replace(/\D/g, "").includes(term)));

    function begin() {
        setForm(blank());
        setFormError("");
        setNotice("");
        setOpen(true);
    }

    async function save(event) {
        event.preventDefault();
        if (busy.current) return;
        if (form.full_name.trim().length < 2) {
            setFormError("Informe o nome completo do cliente.");
            return;
        }
        busy.current = true;
        setSaving(true);
        setFormError("");
        try {
            const created = await base44.entities.ManualCustomer.create(form);
            setManual(prev => [created, ...prev.filter(u => u.id !== created.id)]);
            setOpen(false);
            setQuery("");
            setNotice("Cliente cadastrado com sucesso.");
            await refresh();
        } catch (error) {
            setFormError(error?.message || "Não foi possível cadastrar o cliente. Tente novamente.");
        } finally {
            busy.current = false;
            setSaving(false);
        }
    }

    return (
        <div>
            <div className="flex flex-wrap items-start justify-between gap-4 mb-5">
                <div>
                    <h1 className="font-heading text-2xl tracking-[0.03em] mb-2">Clientes</h1>
                    <p className="text-xs text-muted-foreground">Cadastros da loja e clientes presenciais. Consulte o <Link to="/admin/pedidos" className="underline">histórico de pedidos</Link> separadamente.</p>
                </div>
                <div className="flex flex-wrap gap-2"><Button variant="outline" onClick={() => setHistoryTarget({ customer: null })}>Vendas presenciais</Button><Button onClick={begin} disabled={!available || loading || saving} className="rounded-none">
                    <Plus className="h-4 w-4" /> Novo cliente
                </Button></div>
            </div>
            <div className="flex flex-wrap items-center gap-3 mb-4">
                <div className="relative flex-1 min-w-[180px]">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input aria-label="Buscar clientes" placeholder="Buscar nome, e-mail ou telefone" value={query} onChange={e => setQuery(e.target.value)} className="pl-9 rounded-none" />
                </div>
                <Button variant="outline" className="rounded-none" onClick={refresh} disabled={loading}>
                    <RefreshCw className={loading ? "animate-spin" : ""} /> Atualizar
                </Button>
            </div>
            {notice && <p role="status" className="mb-3 text-sm text-green-700 dark:text-green-400">{notice}</p>}
            {listError && <p role="alert" className="mb-3 text-sm text-destructive">{listError}</p>}
            {loading && !customers.length ? <div className="h-64 bg-background animate-pulse" role="status" aria-label="Carregando clientes" /> : (
                <>
                    <p className="text-xs text-muted-foreground mb-3">{visible.length} de {customers.length} clientes{listError ? " (lista parcial)" : ""}</p>
                    {!visible.length ? (
                        <div className="bg-background p-12 text-center"><p className="text-sm text-muted-foreground">{listError ? "Lista indisponível." : query ? "Nenhum cliente encontrado." : "Nenhum cliente cadastrado."}</p></div>
                    ) : (
                        <div className="bg-background divide-y divide-border">
                            {visible.map(u => (
                                <div key={u.source + u.id} className="grid gap-2 sm:grid-cols-[1.1fr_1.4fr_1fr_auto] sm:items-center px-4 py-4 text-sm">
                                    <div className="min-w-0">
                                        <p className="font-medium break-words">{u.full_name || "—"}</p>
                                        <span className="inline-block mt-1 text-[11px] text-muted-foreground">{u.source}</span>
                                    </div>
                                    <p className="min-w-0 break-words text-muted-foreground">{u.email || "Sem e-mail"}</p>
                                    <p className="text-muted-foreground font-numeric">{u.phone || "Sem telefone"}</p>
                                    <p className="text-xs text-muted-foreground font-numeric">{u.created_date ? new Date(u.created_date).toLocaleDateString("pt-BR") : "—"}</p>
                                <div className="flex flex-wrap gap-2 sm:col-span-full"><Button size="sm" variant="outline" onClick={() => setSaleCustomer(u)}>Registrar venda</Button><Button size="sm" variant="ghost" onClick={() => setHistoryTarget({ customer: u })}>Histórico presencial</Button></div>
                                </div>
                            ))}
                        </div>
                    )}
                </>
            )}
            {saleCustomer && <PhysicalSaleForm customer={saleCustomer} close={() => setSaleCustomer(null)} onSaved={() => {
                setNotice("Venda presencial registrada e estoque atualizado.");
                setHistoryTarget({ customer: saleCustomer }); setSaleCustomer(null);
            }} />}
            {historyTarget && <PhysicalSalesHistory customer={historyTarget.customer} close={() => setHistoryTarget(null)} />}
            <Dialog.Root open={open} onOpenChange={value => { if (!busy.current) setOpen(value); }}>
                <Dialog.Portal>
                <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
                <Dialog.Content className="fixed z-50 left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[calc(100%-2rem)] max-w-md max-h-[90dvh] overflow-y-auto border border-border bg-background p-6 shadow-lg">
                    <div className="mb-5 space-y-2">
                        <Dialog.Title className="font-heading text-xl">Novo cliente presencial</Dialog.Title>
                        <Dialog.Description className="text-sm text-muted-foreground">Cadastro interno, sem criar conta de acesso, pedido ou cobrança.</Dialog.Description>
                    </div>
                    <form onSubmit={save} className="space-y-4">
                        <label className="block text-sm space-y-1">
                            <span>Nome completo *</span>
                            <Input required minLength={2} maxLength={200} autoComplete="off" value={form.full_name} disabled={saving} onChange={e => setForm(prev => ({ ...prev, full_name: e.target.value }))} />
                        </label>
                        <label className="block text-sm space-y-1">
                            <span>E-mail (opcional)</span>
                            <Input type="email" maxLength={254} autoComplete="off" value={form.email} disabled={saving} onChange={e => setForm(prev => ({ ...prev, email: e.target.value }))} />
                        </label>
                        <label className="block text-sm space-y-1">
                            <span>Telefone com DDD (opcional)</span>
                            <Input type="tel" maxLength={30} autoComplete="off" placeholder="(11) 99999-9999" value={form.phone} disabled={saving} onChange={e => setForm(prev => ({ ...prev, phone: e.target.value }))} />
                        </label>
                        {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button type="button" variant="outline" disabled={saving} onClick={() => setOpen(false)}>Cancelar</Button>
                            <Button type="submit" disabled={saving}>{saving ? "Salvando..." : "Salvar cliente"}</Button>
                        </div>
                    </form>
                </Dialog.Content>
                </Dialog.Portal>
            </Dialog.Root>
        </div>
    );
}
