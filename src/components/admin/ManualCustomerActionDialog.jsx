import React, { useState, useRef } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import SearchableSelect from "./SearchableSelect";

const actions = {
    link: {title:"Vincular cliente online",button:"Vincular cadastros",description:"Associe o cadastro presencial à conta criada pelo próprio cliente no site. As compras anteriores ficam reunidas no histórico administrativo."},
    unlink: {title:"Desvincular cadastros",button:"Desvincular",description:"Os cadastros voltarão a aparecer separadamente. Nenhuma venda ou conta online será alterada."},
    archive: {title:"Excluir cadastro presencial",button:"Excluir cadastro",description:"O cadastro sairá da lista ativa. O histórico será preservado e o cadastro poderá ser restaurado em Excluídos."},
    restore: {title:"Restaurar cadastro presencial",button:"Restaurar cadastro",description:"O cadastro voltará à lista ativa de clientes."},
};
export default function ManualCustomerActionDialog({ action, contact, profiles, close, onSaved }) {
    const [selected, setSelected] = useState("");
    const [confirmed, setConfirmed] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const busy = useRef(false);
    const info = actions[action];
    const profile = profiles.find(p => p.id === selected);
    async function submit(e) {
        e.preventDefault();
        if (busy.current || (action === "link" && (!profile || !confirmed))) return;
        busy.current=true; setSaving(true); setError("");
        try {
            const payload = {action, ...(action==="link"?{profile_id:selected,confirm_same_customer:true}:action==="unlink"?{profile_id:contact.linked_profile_id}:{})};
            const result=await base44.entities.ManualCustomer.update(contact.id,payload);
            onSaved(result,action);
        } catch (err) { setError(err.message || "Não foi possível atualizar o cadastro. Tente novamente."); }
        finally { busy.current=false; setSaving(false); }
    }
    return <Dialog.Root open onOpenChange={open=>{if(!open&&!busy.current)close();}}>
        <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60"/>
            <Dialog.Content className="fixed z-50 left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[calc(100%-2rem)] max-w-lg max-h-[90dvh] overflow-y-auto border border-border bg-background p-5 sm:p-6 shadow-lg">
                <Dialog.Title className="font-heading text-xl mb-2">{info.title}</Dialog.Title>
                <Dialog.Description className="text-sm text-muted-foreground mb-4">{info.description}</Dialog.Description>
                <form onSubmit={submit} className="space-y-4">
                    <div className="bg-muted/40 p-3 text-sm space-y-1"><p className="font-medium">{contact.full_name}</p><p className="text-muted-foreground">{contact.email || "Sem e-mail"} · {contact.phone || "Sem telefone"}</p></div>
                    {action==="link" && <>
                        <SearchableSelect label="Cliente online" value={selected} disabled={saving}
                            onChange={v=>{setSelected(v);setConfirmed(false);}} placeholder="Buscar nome, e-mail ou telefone"
                            options={profiles.map(p=>({value:p.id,label:p.full_name || p.email || "Cliente",detail:[p.email,p.phone].filter(Boolean).join(" · "),search:[p.email,p.phone].filter(Boolean).join(" ")}))}
                            emptyText="Nenhum cliente online disponível para vincular." />
                        {profile && <div className="border p-3 text-sm space-y-1"><p className="font-medium">{profile.full_name || "Cliente online"}</p><p>{profile.email || "Sem e-mail"}</p><p>{profile.phone || "Sem telefone"}</p></div>}
                        <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} disabled={!profile||saving} onChange={e=>setConfirmed(e.target.checked)} className="mt-1"/> Confirmo que são a mesma pessoa.</label>
                        <p className="text-xs text-muted-foreground">O vínculo não modifica login, senha, pedidos online ou dados de nenhum cadastro.</p>
                    </>}
                    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                    <div className="flex justify-end flex-wrap gap-2"><Button type="button" variant="outline" disabled={saving} onClick={close}>Cancelar</Button><Button type="submit" variant={action==="archive"?"destructive":"default"} disabled={saving||(action==="link"&&(!profile||!confirmed))}>{saving?"Salvando...":info.button}</Button></div>
                </form>
            </Dialog.Content>
        </Dialog.Portal>
    </Dialog.Root>;
}
