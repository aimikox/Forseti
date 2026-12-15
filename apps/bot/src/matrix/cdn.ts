const MXC = /^mxc:\/\/([\w.:[\]-]{1,255})\/([\w-]{1,255})$/;

export interface MxcRef {
  server: string;
  mediaId: string;
}

// Zerlegt `mxc://server/id`; null, wenn die URL nicht dem Format entspricht.
export function parseMxc(mxc: string | null | undefined): MxcRef | null {
  const m = MXC.exec(mxc ?? '');
  return m ? { server: m[1]!, mediaId: m[2]! } : null;
}

// Bild-Adressen. In Nachrichten wird direkt die mxc://-URL benutzt; das Dashboard bekommt
// einen Link auf den eigenen Medien-Proxy, weil Synapse Medien nur angemeldet herausgibt.
export class Cdn {
  avatar(_userId: string, mxc: string | null | undefined): string | null {
    return parseMxc(mxc) ? mxc! : null;
  }

  guildIcon(_guildId: string, mxc: string | null | undefined): string | null {
    return parseMxc(mxc) ? mxc! : null;
  }

  web(mxc: string | null | undefined): string | null {
    const ref = parseMxc(mxc);
    return ref ? `/api/media/${encodeURIComponent(ref.server)}/${ref.mediaId}` : null;
  }
}
