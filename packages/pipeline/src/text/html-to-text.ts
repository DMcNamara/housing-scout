import * as cheerio from 'cheerio';

export const MAX_LISTING_RAW_TEXT_BYTES = 32_768;

const REMOVED_TAGS = 'script, style, noscript, svg, iframe, nav, footer, header';

/**
 * Truncates text cleanly on a UTF-8 byte boundary (never splitting a multi-byte character).
 */
export function truncateUtf8Bytes(
  text: string,
  maxBytes: number = MAX_LISTING_RAW_TEXT_BYTES,
): string {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= maxBytes) {
    return text;
  }
  let end = maxBytes;
  while (end > 0) {
    const byte = buf[end];
    if (byte === undefined || (byte & 0b1100_0000) !== 0b1000_0000) {
      break;
    }
    end -= 1;
  }
  return buf.subarray(0, end).toString('utf8').trimEnd();
}

/**
 * Converts HTML into normalized plain text suited for LLM extraction and storage:
 * - Strips boilerplate/scripts/styles/SVG/nav/footer/header.
 * - Preserves table rows as pipe-delimited lines so multi-unit AMI/rent/household
 *   tables (including LIHP dashed continuation rows) stay faithful.
 * - Enforces a UTF-8 byte cap (default 32 KB).
 */
export function htmlToListingText(
  html: string,
  maxBytes: number = MAX_LISTING_RAW_TEXT_BYTES,
): string {
  const $ = cheerio.load(html);
  $(REMOVED_TAGS).remove();

  // Format table cells & rows with explicit delimiters before stripping tags.
  $('table tr').each((_idx, tr) => {
    const cells = $(tr)
      .children('th, td')
      .map((_cellIdx, cell) => $(cell).text().replace(/\s+/g, ' ').trim())
      .get();
    $(tr).replaceWith(`\n${cells.join(' | ')}\n`);
  });

  // Preserve block boundaries for headings, paragraphs, list items, divs, and breaks.
  $('br').replaceWith('\n');
  $('p, li, h1, h2, h3, h4, h5, h6, div, section, article, blockquote').each((_idx, el) => {
    $(el).append('\n');
  });

  const normalized = $.root()
    .text()
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();

  return truncateUtf8Bytes(normalized, maxBytes);
}
