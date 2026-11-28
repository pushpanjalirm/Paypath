// Matching replies to owners. Every email is redirected to one inbox, so the
// sender address is useless: each outbound email gets its own Reply-To,
// reply+<token>@<receiving domain>, and a reply to that address belongs to
// the owner (and thread) that email was sent to.

export function replyAddress(token: string, domain: string): string {
  return `reply+${token}@${domain}`;
}

/** Pulls reply tokens out of the addresses a received email was sent to. */
export function replyTokens(addresses: (string | null | undefined)[]): string[] {
  const tokens = new Set<string>();
  for (const a of addresses) {
    for (const m of (a ?? "").matchAll(/reply\+([a-z0-9]+)@/gi)) tokens.add(m[1].toLowerCase());
  }
  return [...tokens];
}

/** The new part of a reply, without the quoted email underneath. */
export function stripQuotedReply(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const cut = lines.findIndex(
    (l, i) =>
      /^On .+wrote:\s*$/i.test(l.trim()) ||
      (/^On .+/i.test(l.trim()) && /wrote:\s*$/i.test(lines[i + 1]?.trim() ?? "")) ||
      /^-{2,}\s*Original Message\s*-{2,}/i.test(l.trim()) ||
      /^From: .+/i.test(l.trim()) ||
      /^>/.test(l),
  );
  const kept = (cut === -1 ? lines : lines.slice(0, cut)).join("\n").trim();
  return kept || text.trim();
}
