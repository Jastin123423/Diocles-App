import type jsPDF from 'jspdf';

export interface SaveDocumentResult {
  success: boolean;
  path?: string;
  fileName?: string;
  error?: string;
  openError?: string;
}

function sanitizeFileName(fileName: string): string {
  const cleaned = (fileName || 'document.pdf')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .trim();
  return cleaned || 'document.pdf';
}

function triggerBrowserDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/**
 * Save any document (CSV, JSON, PDF, Excel, etc.) to the user's downloads folder.
 */
export async function saveDocumentFile(
  content: string | Blob | Uint8Array | ArrayBuffer,
  fileName: string,
  mimeType: string = 'application/octet-stream',
  _openAfterSave: boolean = false
): Promise<SaveDocumentResult> {
  const safeName = sanitizeFileName(fileName);
  try {
    let blob: Blob;
    if (content instanceof Blob) {
      blob = content;
    } else if (content instanceof Uint8Array) {
      blob = new Blob([content.buffer as ArrayBuffer], { type: mimeType });
    } else {
      blob = new Blob([content], { type: mimeType });
    }

    triggerBrowserDownload(blob, safeName);

    return {
      success: true,
      path: safeName,
      fileName: safeName,
    };
  } catch (err: any) {
    return {
      success: false,
      fileName: safeName,
      error: err?.message || 'Failed to save document file.',
    };
  }
}

/**
 * Save a jsPDF document as a downloadable PDF file.
 */
export async function saveAndOpenPdf(
  doc: jsPDF,
  fileName: string
): Promise<SaveDocumentResult> {
  const safeName = sanitizeFileName(
    fileName.toLowerCase().endsWith('.pdf') ? fileName : `${fileName}.pdf`
  );

  try {
    const pdfBlob = doc.output('blob');
    triggerBrowserDownload(pdfBlob, safeName);

    return {
      success: true,
      path: safeName,
      fileName: safeName,
    };
  } catch (err: any) {
    return {
      success: false,
      fileName: safeName,
      error: err?.message || 'Failed to generate or save PDF document.',
    };
  }
}
