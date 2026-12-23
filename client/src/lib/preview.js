// The PDF the page can show itself, or null. A PDF on another address (`linked`, `noPreview`) can only be opened.
export function previewFileId(offering) {
  if (offering.noPreview || (offering.linked && !offering.pdfFileId)) return null;
  return offering.pdfFileId || (offering.contentType === 'application/pdf' ? offering.fileId : null);
}
