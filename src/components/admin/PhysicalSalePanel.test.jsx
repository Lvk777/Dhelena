// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PhysicalSaleForm, PhysicalSalesHistory } from './PhysicalSalePanel';
import { base44 } from '@/api/base44Client';
vi.mock('@/api/base44Client', () => ({base44: {entities:{Product:{list:vi.fn()}},custom:{createPhysicalSale:vi.fn(),physicalSales:vi.fn(),cancelPhysicalSale:vi.fn()}}}));
const customer={id:'customer',full_name:'Cliente teste',source:'Presencial'};
const product={id:'p1',name:'Bolsa Teste',status:'published',price:25,colors:[{id:'blue',name:'Azul',stock:{Mini:2}}],sizes:['Mini']};
beforeEach(()=>{vi.resetAllMocks();base44.entities.Product.list.mockResolvedValue([product]);});
afterEach(cleanup);
async function fill() {
    await waitFor(()=>expect(screen.getByRole('combobox',{name:'Produto'}).disabled).toBe(false));
    fireEvent.focus(screen.getByRole('combobox',{name:'Produto'}));
    fireEvent.change(screen.getByRole('combobox',{name:'Produto'}),{target:{value:'bolsa'}});
    fireEvent.click(await screen.findByRole('option',{name:/Bolsa Teste/}));
    fireEvent.change(screen.getByLabelText('Cor'),{target:{value:'blue'}});
    fireEvent.change(screen.getByLabelText('Tamanho'),{target:{value:'Mini'}});
    fireEvent.change(screen.getByLabelText('Quantidade'),{target:{value:'2'}});
    fireEvent.click(screen.getByRole('button',{name:'Adicionar produto'}));
    fireEvent.change(screen.getByLabelText('Desconto (R$)'),{target:{value:'5'}});
    fireEvent.click(screen.getByLabelText(/Confirmo que recebi/));
}
test('confirms selected items and payment, with cents and stable key on uncertain response',async()=>{
    const onSaved=vi.fn();base44.custom.createPhysicalSale.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({id:'sale'});
    render(<PhysicalSaleForm customer={customer} close={vi.fn()} onSaved={onSaved}/>);
    await fill();
    expect(screen.getByRole('button',{name:'Adicionar produto'}).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button',{name:'Confirmar venda e baixar estoque'}));
    await screen.findByRole('button',{name:'Confirmar resultado novamente'});
    fireEvent.click(screen.getByRole('button',{name:'Confirmar resultado novamente'}));
    await waitFor(()=>expect(onSaved).toHaveBeenCalledWith({id:'sale'}));
    const payload=base44.custom.createPhysicalSale.mock.calls[0][0];
    expect(payload).toMatchObject({customer_type:'manual',customer_id:'customer',payment_received:true,discount_cents:500,expected_total_cents:4500,items:[{productId:'p1',colorId:'blue',size:'Mini',qty:2,expected_unit_cents:2500}]});
    expect(base44.custom.createPhysicalSale.mock.calls[1][0]).toEqual(payload);
});
test('cancellation requires explicit stock decision and external refund confirmation',async()=>{
    base44.custom.physicalSales.mockResolvedValue({sales:[{id:'sale',customer_name:'Cliente teste',total_cents:2500,discount_cents:0,payment_method:'pix',created_at:'2026-12-17T12:00:00Z',items:[]}],confirmed:1,count:1,revenue_cents:2500});
    base44.custom.cancelPhysicalSale.mockResolvedValue({id:'sale'});
    render(<PhysicalSalesHistory customer={customer} close={vi.fn()}/>);
    fireEvent.click(await screen.findByRole('button',{name:'Cancelar venda'}));
    fireEvent.change(screen.getByLabelText('Motivo do cancelamento'),{target:{value:'Produto não retornou'}});
    fireEvent.click(screen.getByLabelText(/Confirmo que o reembolso/));
    expect(screen.getByRole('button',{name:'Confirmar cancelamento'}).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/Não, manter/));
    fireEvent.click(screen.getByRole('button',{name:'Confirmar cancelamento'}));
    await waitFor(()=>expect(base44.custom.cancelPhysicalSale).toHaveBeenCalledWith('sale',{reason:'Produto não retornou',restore_stock:false,refund_confirmed:true}));
});

test('product dropdown supports typing SKU or color, no match and keyboard selection',async()=>{
    base44.entities.Product.list.mockResolvedValue([{...product,sku:'BL-123'},{...product,id:'p2',name:'Vestido Amarelo',sku:'VE-002',colors:[{id:'yellow',name:'Amarelo',stock:{Mini:1}}]}]);
    render(<PhysicalSaleForm customer={customer} close={vi.fn()} onSaved={vi.fn()}/>);
    const picker=screen.getByRole('combobox',{name:'Produto'});
    await waitFor(()=>expect(picker.disabled).toBe(false));
    fireEvent.focus(picker); fireEvent.change(picker,{target:{value:'inexistente'}});
    expect(screen.getByText('Nenhum produto encontrado.')).toBeTruthy();
    fireEvent.change(picker,{target:{value:'BL-123'}});
    expect(screen.getAllByRole('option',{name:/Bolsa Teste/})).toHaveLength(1);
    expect(screen.queryByRole('option',{name:/Vestido Amarelo/})).toBeNull();
    fireEvent.keyDown(picker,{key:'Enter'});
    expect(picker.value).toMatch(/Bolsa Teste/);
    expect(screen.getByRole('option',{name:'Azul'})).toBeTruthy();
});
