// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Customers from './Customers';
import { base44 } from '@/api/base44Client';

vi.mock('@/api/base44Client', () => ({ base44: { entities: {
    User: { list: vi.fn() },
    ManualCustomer: { list: vi.fn(), create: vi.fn() },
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
