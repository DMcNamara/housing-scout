/** Listing URLs come from outside sources, so only `https:` ones may become links. */
export function isSafeHttpsUrl(rawUrl: string | null): rawUrl is string {
  if (!rawUrl) return false;
  try {
    return new URL(rawUrl).protocol === 'https:';
  } catch {
    return false;
  }
}
