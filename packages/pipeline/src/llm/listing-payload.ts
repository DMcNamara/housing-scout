const DELIMITER_RE = /<\s*\/?\s*listing_payload[^>]*>?/gi;

/**
 * Removes anything resembling a `<listing_payload>` tag from untrusted text so a
 * listing can never close the isolation block early and pose as instructions.
 */
export function neutralizePayloadDelimiters(text: string): string {
  return text.replace(DELIMITER_RE, '[tag removed]');
}

/**
 * Wraps all listing-derived content (title, URL, extracted quotes, body text)
 * inside a single `<listing_payload>` block.
 */
export function wrapListingPayload(sections: Array<string | null | undefined>): string {
  const body = sections.filter((section): section is string => Boolean(section)).join('\n');
  return ['<listing_payload>', neutralizePayloadDelimiters(body), '</listing_payload>'].join('\n');
}
