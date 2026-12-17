import React, { useId, useRef, useState, useEffect } from "react";
import { ChevronDown, Search } from "lucide-react";
import { Input } from "@/components/ui/input";

export const cleanSearch = value => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

// Inline dropdown, so it remains inside the parent dialog's focus trap on mobile.
export default function SearchableSelect({ label, options, value, onChange, disabled, placeholder = "Digite para buscar", emptyText = "Nenhum resultado." }) {
    const id = useId();
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const [active, setActive] = useState(0);
    const input = useRef(null);
    const matches = options.filter(option => cleanSearch(option.label + " " + (option.search || "")).includes(cleanSearch(query)));
    const selected = options.find(option => option.value === value);
    const expanded = open && !disabled;
    const current = Math.min(active, Math.max(0, matches.length - 1));
    useEffect(() => {
        if (expanded && matches.length) document.getElementById(id + "-option-" + current)?.scrollIntoView?.({block:"nearest"});
    }, [expanded, current, id, matches.length]);
    function show() {
        if (disabled || open) return;
        setQuery(""); setActive(0); setOpen(true);
    }
    function choose(option) {
        onChange(option.value);
        setOpen(false); setQuery("");
        input.current?.focus();
    }
    function keyDown(e) {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!expanded) { show(); return; }
            setActive(i => Math.max(0, Math.min(matches.length - 1, i + (e.key === "ArrowDown" ? 1 : -1))));
        } else if (e.key === "Enter" && expanded) {
            e.preventDefault();
            if (matches[current]) choose(matches[current]);
        } else if (e.key === "Escape" && expanded) {
            e.preventDefault(); e.stopPropagation(); setOpen(false); setQuery("");
        }
    }
    return <div className="space-y-1 text-sm" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) { setOpen(false); setQuery(""); } }}>
        <label htmlFor={id}>{label}</label>
        <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
            <Input ref={input} id={id} role="combobox" aria-autocomplete="list" aria-expanded={expanded}
                aria-controls={id + "-list"} aria-activedescendant={expanded && matches.length ? id + "-option-" + current : undefined}
                autoComplete="off" disabled={disabled} placeholder={placeholder} className="pl-9 pr-9"
                value={expanded ? query : selected?.label || ""} onFocus={show} onClick={show} onKeyDown={keyDown}
                onChange={e => { if (!expanded) setOpen(true); setQuery(e.target.value); setActive(0); if (value) onChange(""); }} />
            <button type="button" aria-label={"Abrir lista de " + label.toLowerCase()} tabIndex={-1} disabled={disabled}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-muted-foreground"
                onMouseDown={e => e.preventDefault()} onClick={() => { if (expanded) { setOpen(false); setQuery(""); } else { input.current?.focus(); show(); } }}>
                <ChevronDown className="h-4 w-4" />
            </button>
        </div>
        {expanded && <div id={id + "-list"} role="listbox" aria-label={"Opções de " + label.toLowerCase()} className="max-h-52 overflow-auto border rounded-md bg-background shadow-sm p-1">
            {matches.map((option, i) => <button key={option.value} id={id + "-option-" + i} role="option" aria-selected={value === option.value}
                type="button" tabIndex={-1} className={"block w-full text-left px-3 py-2 rounded text-sm hover:bg-muted " + (i === current ? "bg-muted" : "")}
                onMouseDown={e => e.preventDefault()} onClick={() => choose(option)}>{option.label}{option.detail && <span className="block text-xs text-muted-foreground">{option.detail}</span>}</button>)}
            {!matches.length && <p role="status" className="px-3 py-2 text-muted-foreground">{emptyText}</p>}
        </div>}
    </div>;
}
