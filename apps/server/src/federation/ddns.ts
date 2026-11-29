/**
 * Dynamic DNS: a fixed name (e.g. yourname.duckdns.org) that follows this home's internet
 * address, so friends' servers keep finding it after the address changes. DuckDNS is free and
 * needs only a token; it reads the address from the request itself.
 */
export interface DuckDnsConfig {
  /** The name without .duckdns.org, e.g. "alexmovies". */
  domain: string;
  token: string;
}

export const duckDnsHost = (c: DuckDnsConfig) => `${c.domain}.duckdns.org`;

export function validDuckDomain(s: string): boolean {
  return /^[a-z0-9-]{1,63}$/i.test(s);
}

export async function updateDuckDns(c: DuckDnsConfig, fetchImpl: typeof fetch = fetch): Promise<void> {
  const url = `https://www.duckdns.org/update?domains=${encodeURIComponent(c.domain)}&token=${encodeURIComponent(c.token)}&ip=`;
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
  const text = (await res.text()).trim();
  if (!res.ok || !text.startsWith('OK')) throw new Error('DuckDNS refused the update: check the name and token');
}
