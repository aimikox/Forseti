const MXC = /^mxc:\/\/([\w.:[\]-]{1,255})\/([\w-]{1,255})$/;

export interface MxcRef {
  server: string;
  mediaId: string;
}

// Splits `mxc://server/id`; null if the URL doesn't match the format.
export function parseMxc(mxc: string | null | undefined): MxcRef | null {
  const m = MXC.exec(mxc ?? '');
  return m ? { server: m[1]!, mediaId: m[2]! } : null;
}

// Image addresses. Messages use the mxc:// URL directly; the dashboard gets
// a link to the bot's own media proxy, because Synapse only hands out media to signed-in users.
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
