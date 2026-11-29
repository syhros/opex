/**
 * Opening the sharing port on the home router with UPnP (Internet Gateway Device), the way game
 * consoles and Plex do it: find the router by SSDP, read its description, and ask its
 * WANIPConnection / WANPPPConnection service to forward a TCP port to this machine. Mappings
 * are leased and renewed, so they disappear by themselves when opex stops.
 */
import dgram from 'node:dgram';
import http from 'node:http';

export interface Gateway {
  controlUrl: string;
  serviceType: string;
  /** This machine's address as the router sees it. */
  localAddress: string;
}

const SSDP_ADDR = '239.255.255.250';
const SEARCH_TARGETS = ['urn:schemas-upnp-org:device:InternetGatewayDevice:1', 'urn:schemas-upnp-org:device:InternetGatewayDevice:2'];

function ssdpSearch(timeoutMs: number): Promise<string[]> {
  return new Promise((resolve) => {
    const found = new Set<string>();
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const done = () => {
      try {
        sock.close();
      } catch {
        /* already closed */
      }
      resolve([...found]);
    };
    sock.on('message', (msg) => {
      const loc = /^location:\s*(\S+)/im.exec(msg.toString())?.[1];
      if (loc) found.add(loc);
    });
    sock.on('error', done);
    sock.bind(0, () => {
      for (const st of SEARCH_TARGETS) {
        const m = Buffer.from(`M-SEARCH * HTTP/1.1\r\nHOST: ${SSDP_ADDR}:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${st}\r\n\r\n`);
        sock.send(m, 1900, SSDP_ADDR);
      }
    });
    setTimeout(done, timeoutMs);
  });
}

function httpText(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; text: string; localAddress: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: init.method ?? 'GET', headers: init.headers, timeout: 5000 }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text, localAddress: req.socket?.localAddress?.replace(/^::ffff:/, '') ?? '' }));
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    if (init.body) req.write(init.body);
    req.end();
  });
}

/** The WAN connection service in a device description, with its absolute control URL. */
export function parseDescription(xml: string, location: string): { controlUrl: string; serviceType: string } | null {
  const base = /<URLBase>\s*([^<\s]+)\s*<\/URLBase>/i.exec(xml)?.[1] ?? location;
  for (const svc of xml.match(/<service>[\s\S]*?<\/service>/gi) ?? []) {
    const type = /<serviceType>\s*([^<\s]+)\s*<\/serviceType>/i.exec(svc)?.[1] ?? '';
    if (!/WAN(IP|PPP)Connection/.test(type)) continue;
    const ctl = /<controlURL>\s*([^<\s]+)\s*<\/controlURL>/i.exec(svc)?.[1];
    if (ctl) return { controlUrl: new URL(ctl, base).toString(), serviceType: type };
  }
  return null;
}

export async function findGateway(timeoutMs = 3000): Promise<Gateway | null> {
  for (const location of await ssdpSearch(timeoutMs)) {
    try {
      const desc = await httpText(location);
      const svc = parseDescription(desc.text, location);
      if (svc) return { ...svc, localAddress: desc.localAddress };
    } catch {
      /* try the next one */
    }
  }
  return null;
}

async function soap(gw: Gateway, action: string, args: Record<string, string | number>): Promise<string> {
  const body =
    `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">` +
    `<s:Body><u:${action} xmlns:u="${gw.serviceType}">` +
    Object.entries(args).map(([k, v]) => `<${k}>${String(v).replace(/[<&>]/g, '')}</${k}>`).join('') +
    `</u:${action}></s:Body></s:Envelope>`;
  const r = await httpText(gw.controlUrl, {
    method: 'POST',
    headers: { 'content-type': 'text/xml; charset="utf-8"', soapaction: `"${gw.serviceType}#${action}"` },
    body,
  });
  if (r.status !== 200) {
    const desc = /<errorDescription>([^<]*)<\/errorDescription>/i.exec(r.text)?.[1];
    throw new Error(desc ? `Router refused: ${desc}` : `Router answered ${r.status}`);
  }
  return r.text;
}

export async function addPortMapping(gw: Gateway, externalPort: number, internalPort: number, leaseSeconds: number): Promise<void> {
  await soap(gw, 'AddPortMapping', {
    NewRemoteHost: '',
    NewExternalPort: externalPort,
    NewProtocol: 'TCP',
    NewInternalPort: internalPort,
    NewInternalClient: gw.localAddress,
    NewEnabled: 1,
    NewPortMappingDescription: 'opex sharing',
    NewLeaseDuration: leaseSeconds,
  });
}

export async function deletePortMapping(gw: Gateway, externalPort: number): Promise<void> {
  await soap(gw, 'DeletePortMapping', { NewRemoteHost: '', NewExternalPort: externalPort, NewProtocol: 'TCP' });
}

export async function externalAddress(gw: Gateway): Promise<string | null> {
  const r = await soap(gw, 'GetExternalIPAddress', {});
  return /<NewExternalIPAddress>\s*([^<\s]*)\s*<\/NewExternalIPAddress>/i.exec(r)?.[1] || null;
}

/** A router address that isn't on the public internet (carrier-grade NAT or a second router). */
export function isPrivateAddress(ip: string): boolean {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n))) return false;
  return p[0] === 10 || (p[0] === 172 && p[1]! >= 16 && p[1]! <= 31) || (p[0] === 192 && p[1] === 168) || (p[0] === 100 && p[1]! >= 64 && p[1]! <= 127) || p[0] === 127;
}
