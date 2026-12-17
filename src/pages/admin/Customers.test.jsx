// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Customers from './Customers';
import { base44 } from '@/api/base44Client';

vi.mock('@/api/base44Client', () => ({ base44: { entities: {
    User: { list: vi.fn() },
    ManualCustomer: { list: vi.fn(), create: vi.fn(), update: vi.fn() },
} } }));
beforeEach(() => {
    vi.resetAllMocks();
    base44.entities.User.list.mockResolvedValue([
        { id: '1', full_name: 'Cliente Online', email: 'online@example.test', role: 'customer' },
        { id: '2', full_name: 'Admin interno', role: 'admin' },
    ]);
    base44.entities.ManualCustomer.list.mockResolvedValue([]);
});
afterEach(cleanup);

const renderPage = () => render(<MemoryRouter><Customers /></MemoryRouter>);
async function openForm() {
    renderPage();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Novo cliente' }).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Novo cliente' }));
}

test('manual customer can be created with only a name and appears alongside online accounts', async () => {
    base44.entities.ManualCustomer.create.mockImplementation(async form => {
        const record = { ...form, email: null, phone: null };
        base44.entities.ManualCustomer.list.mockResolvedValue([record]);
        return record;
    });
    await openForm();
    fireEvent.change(screen.getByLabelText('Nome completo *'), { target: { value: 'Cliente Presencial' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar cliente' }));
    await waitFor(() => expect(screen.getByText('Cliente Presencial')).toBeTruthy());
    expect(screen.getByText('Presencial')).toBeTruthy();
    expect(screen.getByText('Cliente Online')).toBeTruthy();
    expect(screen.queryByText('Admin interno')).toBeNull();
    expect(base44.entities.ManualCustomer.create).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText('Buscar clientes'), { target: { value: 'presencial' } });
    expect(screen.queryByText('Cliente Online')).toBeNull();
});

test('save failure keeps form and input intact', async () => {
    base44.entities.ManualCustomer.create.mockRejectedValue(new Error('Já existe um cadastro com este e-mail.'));
    await openForm();
    fireEvent.change(screen.getByLabelText('Nome completo *'), { target: { value: 'Cliente Teste' } });
    fireEvent.change(screen.getByLabelText('E-mail (opcional)'), { target: { value: 'online@example.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar cliente' }));
    await waitFor(() => expect(screen.getByText('Já existe um cadastro com este e-mail.')).toBeTruthy());
    expect(screen.getByLabelText('Nome completo *').value).toBe('Cliente Teste');
    expect(screen.getByRole('dialog')).toBeTruthy();
});

test('failed manual load preserves online list and disables creation', async () => {
    base44.entities.ManualCustomer.list.mockRejectedValue(new Error('Unavailable'));
    renderPage();
    await waitFor(() => expect(screen.getByText('Cliente Online')).toBeTruthy());
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Novo cliente' }).disabled).toBe(true);
});

test('manually associates a physical contact with a matching online customer after confirmation', async () => {
    const contact={id:'manual-1',full_name:'Contato presencial',phone:'11999991234'};
    base44.entities.ManualCustomer.list.mockResolvedValue([contact]);
    base44.entities.ManualCustomer.update.mockImplementation(async (id,data)=>{
        const linked={...contact,linked_profile_id:data.profile_id};
        base44.entities.ManualCustomer.list.mockResolvedValue([linked]); return linked;
    });
    renderPage();
    fireEvent.click(await screen.findByRole('button',{name:'Vincular cliente online'}));
    const picker=screen.getByRole('combobox',{name:'Cliente online'});
    fireEvent.focus(picker); fireEvent.change(picker,{target:{value:'online@example.test'}});
    fireEvent.click(await screen.findByRole('option',{name:/Cliente Online/}));
    expect(screen.getByRole('button',{name:'Vincular cadastros'}).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Confirmo que são a mesma pessoa.'));
    fireEvent.click(screen.getByRole('button',{name:'Vincular cadastros'}));
    await waitFor(()=>expect(screen.getByText('Online + presencial')).toBeTruthy());
    expect(base44.entities.ManualCustomer.update).toHaveBeenCalledWith('manual-1',{action:'link',profile_id:'1',confirm_same_customer:true});
    expect(screen.queryByRole('button',{name:'Vincular cliente online'})).toBeNull();
    expect(screen.getByRole('button',{name:'Desvincular'})).toBeTruthy();
    expect(screen.getByText(/Presencial: Contato presencial/)).toBeTruthy();
});
test('excludes and restores a physical contact without deleting its history', async () => {
    const contact={id:'manual-test',full_name:'Teste'};
    base44.entities.ManualCustomer.list.mockResolvedValue([contact]);
    base44.entities.ManualCustomer.update.mockImplementation(async (id,data)=>{
        const updated={...contact,archived_at:data.action==='archive'?'2026-12-17T12:00:00Z':null};
        base44.entities.ManualCustomer.list.mockResolvedValue([updated]);return updated;
    });
    renderPage();
    fireEvent.click(await screen.findByRole('button',{name:'Excluir cadastro'}));
    fireEvent.click(screen.getByRole('dialog').querySelector('button[type=submit]'));
    await waitFor(()=>expect(screen.queryByText('Teste',{exact:true})).toBeNull());
    expect(screen.getByText('Cliente Online')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Excluídos (1)'}));
    expect(screen.getByText('Teste',{exact:true})).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Restaurar',exact:true}));
    fireEvent.click(screen.getByRole('button',{name:'Restaurar cadastro'}));
    await waitFor(()=>expect(screen.queryByText('Teste',{exact:true})).toBeNull());
    fireEvent.click(screen.getByRole('button',{name:'Clientes ativos'}));
    expect(screen.getByText('Teste',{exact:true})).toBeTruthy();
});
