// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Categories from './Categories';
import { BoutiqueDialogsProvider } from '@/components/BoutiqueDialogs';
import { base44 } from '@/api/base44Client';
import { getDimensions, cropAndResize } from '@/lib/imageProcessor';

vi.mock('@/api/base44Client', () => ({ base44: {
    entities: { Category: { list: vi.fn(), update: vi.fn() } },
    integrations: { Core: { UploadFile: vi.fn() } },
    functions: { invoke: vi.fn() },
} }));
vi.mock('react-easy-crop', () => ({ default: function FakeCropper({ onCropComplete }) {
    React.useEffect(() => { onCropComplete(null, { x: 0, y: 0, width: 800, height: 1067 }); }, [onCropComplete]);
    return <div />;
} }));
vi.mock('@/lib/imageProcessor', async importOriginal => ({
    ...await importOriginal(),
    getDimensions: vi.fn(), cropAndResize: vi.fn(),
}));
const original = { id: 'category', name: 'Vestidos', slug: 'vestidos', image: 'https://example.test/old.webp', description: 'Original', status: 'active', sort_order: 1 };
beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('Image', class { set src(value) { this._src = value; queueMicrotask(() => this.onload?.()); } get src() { return this._src; } });
    URL.createObjectURL = vi.fn(() => 'blob:category-test');
    URL.revokeObjectURL = vi.fn();
    getDimensions.mockResolvedValue({ img: { src: 'blob:category-test' }, dims: { width: 800, height: 1067 } });
    cropAndResize.mockResolvedValue({ blob: new Blob(['image'], { type: 'image/webp' }), ext: '.webp' });
    base44.entities.Category.list.mockResolvedValue([original]);
    base44.entities.Category.update.mockImplementation(async (_id, data) => {
        base44.entities.Category.list.mockResolvedValue([{ ...original, ...data }]);
        return { ...original, ...data };
    });
    base44.integrations.Core.UploadFile.mockResolvedValue({ file_url: 'https://example.test/new.webp' });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
async function openEditor() {
    render(<BoutiqueDialogsProvider><Categories /></BoutiqueDialogsProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Editar categoria Vestidos' }));
    return screen.getByRole('dialog', { name: 'Editar categoria' });
}
function selectFile(dialog, file) { fireEvent.change(dialog.querySelector('input[type=file]'), { target: { files: [file] } }); }
const img = new File(['image'], 'photo.png', { type: 'image/png' });

test('replacement uses nested cropper, blocks early save, uploads to category folder and patches only image', async () => {
    const editor = await openEditor();
    selectFile(editor, img);
    const crop = await screen.findByRole('dialog', { name: /Ajustar Imagem/ });
    expect(within(editor).getByText('Aguarde a imagem').closest('button').disabled).toBe(true);
    const confirm = within(crop).getByRole('button', { name: 'Usar imagem' });
    await waitFor(() => expect(confirm.disabled).toBe(false));
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Ajustar Imagem/ })).toBeNull());
    expect(base44.integrations.Core.UploadFile).toHaveBeenCalledWith(expect.objectContaining({ folder: 'category' }));
    expect(within(editor).getByAltText('Imagem da categoria').getAttribute('src')).toBe('https://example.test/new.webp');
    expect(base44.entities.Category.update).not.toHaveBeenCalled();
    fireEvent.click(within(editor).getByRole('button', { name: 'Salvar categoria' }));
    await waitFor(() => expect(base44.entities.Category.update).toHaveBeenCalledWith('category', { image: 'https://example.test/new.webp' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Editar categoria' })).toBeNull());
});

test('invalid replacement preserves existing image and allows retry', async () => {
    const editor = await openEditor();
    selectFile(editor, new File(['bad'], 'invalid.txt', { type: 'text/plain' }));
    expect((await within(editor).findByRole('alert')).textContent).toContain('Formato não suportado');
    expect(within(editor).getByAltText('Imagem da categoria').getAttribute('src')).toBe(original.image);
    expect(within(editor).getByRole('button', { name: 'Trocar' }).disabled).toBe(false);
    expect(base44.entities.Category.update).not.toHaveBeenCalled();
    selectFile(editor, img);
    expect(await screen.findByRole('dialog', { name: /Ajustar Imagem/ })).toBeTruthy();
});

test('upload failure allows retry without losing previous picture', async () => {
    base44.integrations.Core.UploadFile.mockRejectedValueOnce(new Error('upload failed'));
    const editor = await openEditor();
    selectFile(editor, img);
    const crop = await screen.findByRole('dialog', { name: /Ajustar Imagem/ });
    const confirm = within(crop).getByRole('button', { name: 'Usar imagem' });
    await waitFor(() => expect(confirm.disabled).toBe(false));
    fireEvent.click(confirm);
    await within(crop).findByText(/Não foi possível processar ou enviar/);
    expect(within(editor).getByAltText('Imagem da categoria').getAttribute('src')).toBe(original.image);
    expect(base44.entities.Category.update).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Ajustar Imagem/ })).toBeNull());
    expect(within(editor).getByAltText('Imagem da categoria').getAttribute('src')).toBe('https://example.test/new.webp');
});
