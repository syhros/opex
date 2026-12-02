import { addressReach } from './reach';

/** One of your sign-ins (Settings → Account → Signed-in devices). */
export interface DeviceSession {
  /** Names the sign-in in the API; not the cookie. */
  id: string;
  /** "Chrome on Windows", "opex for Windows", "Safari on iPhone". */
  name: string;
  kind: 'desktop' | 'phone' | 'tablet' | 'tv' | 'app' | 'unknown';
  /** The address it was last used from, and whether that's here, Tailscale or elsewhere. */
  ip: string | null;
  where: 'this network' | 'Tailscale' | 'elsewhere' | null;
  createdAt: string;
  lastSeenAt: string;
  /** The sign-in this request came from. */
  current: boolean;
}

/** A readable name for a browser's user agent, and what sort of device it is. */
export function describeUserAgent(ua: string | null | undefined): { name: string; kind: DeviceSession['kind'] } {
  if (!ua) return { name: 'Unknown device', kind: 'unknown' };
  const os = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua) || (/Macintosh/.test(ua) && /Mobile\//.test(ua))
      ? 'iPad'
      : /Android/.test(ua)
        ? /Mobile/.test(ua)
          ? 'Android phone'
          : 'Android tablet'
        : /CrOS/.test(ua)
          ? 'ChromeOS'
          : /Windows/.test(ua)
            ? 'Windows'
            : /Mac OS X|Macintosh/.test(ua)
              ? 'Mac'
              : /SmartTV|Tizen|Web0S|webOS|AFT[A-Z]|BRAVIA|Android TV|GoogleTV/i.test(ua)
                ? 'TV'
                : /Linux/.test(ua)
                  ? 'Linux'
                  : null;
  const kind: DeviceSession['kind'] =
    os === 'iPhone' || os === 'Android phone' ? 'phone' : os === 'iPad' || os === 'Android tablet' ? 'tablet' : os === 'TV' ? 'tv' : os ? 'desktop' : 'unknown';
  // The opex desktop app is Electron, which names itself in the user agent.
  if (/Electron\//.test(ua)) return { name: os ? `opex for ${os}` : 'opex app', kind: 'app' };
  const browser = /Edg(e|A|iOS)?\//.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/.test(ua)
      ? 'Opera'
      : /SamsungBrowser\//.test(ua)
        ? 'Samsung Internet'
        : /Firefox\/|FxiOS\//.test(ua)
          ? 'Firefox'
          : /CriOS\/|Chrome\//.test(ua)
            ? 'Chrome'
            : /Safari\//.test(ua)
              ? 'Safari'
              : null;
  if (!browser && !os) return { name: ua.length > 40 ? `${ua.slice(0, 40)}…` : ua, kind: 'unknown' };
  return { name: browser && os ? `${browser} on ${os}` : (browser ?? os)!, kind };
}

/** Where an address is, in words: this network, Tailscale or elsewhere. */
export function addressPlace(ip: string | null | undefined): DeviceSession['where'] {
  if (!ip) return null;
  const host = ip.replace(/^::ffff:/, '');
  const reach = addressReach(`http://${host.includes(':') ? `[${host}]` : host}`);
  return reach === 'local' ? 'this network' : reach === 'tailnet' ? 'Tailscale' : reach === 'public' ? 'elsewhere' : null;
}
