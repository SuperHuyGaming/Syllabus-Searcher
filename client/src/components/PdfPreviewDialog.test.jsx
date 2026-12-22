import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import PdfPreviewDialog from './PdfPreviewDialog';
import SyllabusButtons from './SyllabusButtons';

globalThis.React = React;

// jsdom can't run pdf.js; a linked file never needs it.
vi.mock('pdfjs-dist', () => ({ AnnotationMode: {}, PDFWorker: class {}, getDocument: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('PDFs served from another address', () => {
  const pdf = { fileId: 'a'.repeat(24), contentType: 'application/pdf' };

  test('no Preview button when the API says the PDF is elsewhere; it still opens in a new tab', () => {
    const { rerender } = render(<SyllabusButtons offering={pdf} onPreview={() => {}} />);
    expect(screen.getByRole('button', { name: 'Preview' })).toBeInTheDocument();

    rerender(<SyllabusButtons offering={{ ...pdf, noPreview: true }} onPreview={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Preview' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View syllabus' })).toHaveAttribute('target', '_blank');
  });

  test('a preview that turns out to be a redirect offers the file in a new tab instead of an error', async () => {
    // What fetch gives for a redirect with redirect: 'manual'. Following it is refused by the site's CSP.
    vi.stubGlobal('fetch', vi.fn(async (url, { redirect } = {}) => {
      if (redirect !== 'manual') throw new TypeError('Failed to fetch');
      return { type: 'opaqueredirect', ok: false, status: 0 };
    }));
    render(<PdfPreviewDialog open onClose={() => {}} fileId={pdf.fileId} />);
    expect(await screen.findByText(/can't be previewed/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open syllabus' })).toHaveAttribute('href', `/api/syllabi/${pdf.fileId}`);
    expect(screen.queryByText(/Could not load/)).not.toBeInTheDocument();
  });
});
