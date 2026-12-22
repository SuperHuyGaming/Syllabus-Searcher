// Plain text of an uploaded file, for the AI check. PDFs are read with unpdf
// (a small serverless build of pdf.js); HTML pages have their tags removed.
// unpdf is an ES module, so it's loaded with import() the first time it's needed.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

// Drops comments, scripts, styles and the head in one pass. A block that never closes is left in,
// and its closing tag is looked for only once, so a broken page takes no longer than a good one.
function withoutBlocks(html) {
  const open = /<!--|<(script|style|head)\b/gi;
  const unclosed = new Set();
  let kept = '';
  let from = 0;
  let match;
  while ((match = open.exec(html)) !== null) {
    const tag = match[1]?.toLowerCase();
    if (unclosed.has(tag)) continue;
    const close = tag ? new RegExp(`</${tag}\\s*>`, 'gi') : /-->/g;
    close.lastIndex = open.lastIndex;
    if (!close.test(html)) {
      unclosed.add(tag);
      continue;
    }
    kept += `${html.slice(from, match.index)} `;
    from = close.lastIndex;
    open.lastIndex = from;
  }
  return kept + html.slice(from);
}

function htmlText(html) {
  return withoutBlocks(html)
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/h\d)\b[^<>]*>/gi, '\n')
    .replace(/<[^<>]+>/g, ' ')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (match, name) => {
      if (name[0] === '#') {
        const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
        return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ' ';
      }
      return ENTITIES[name.toLowerCase()] ?? match;
    });
}

// Collapses runs of spaces but keeps line breaks, which help the model see headings.
const tidy = (text) =>
  text
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n[\s]*/g, '\n')
    .trim();

async function pdfText(buffer) {
  const { extractText } = await import('unpdf');
  const { text } = await extractText(new Uint8Array(buffer), { mergePages: true });
  return text;
}

async function fileText(buffer, contentType) {
  const type = String(contentType || '');
  if (type.startsWith('application/msword')) return '';
  const raw = type.startsWith('text/html') ? htmlText(buffer.toString('utf8')) : await pdfText(buffer);
  return tidy(raw);
}

module.exports = { fileText, htmlText };
