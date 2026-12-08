// SSRF protection. TraceQA makes a real Chromium on OUR server load whatever
// URL a user submits, then stores screenshots in a public bucket. Without
// these checks, anyone could point it at addresses only the server can reach
// (http://169.254.169.254/ cloud metadata with IAM credentials, localhost
// admin panels, 10.x/192.168.x internal services) and read the result back
// from the step screenshots.
import { lookup } from "node:dns/promises";
import { BlockList } from "node:net";

// Every range that is not the public internet. Checked against the RESOLVED
// IP, not the hostname string: names like "metadata.google.internal" or
// "anything.nip.io" are harmless-looking text that resolves to private IPs.
const BLOCKED = new BlockList();
BLOCKED.addSubnet("0.0.0.0", 8, "ipv4"); // "this host" (0.0.0.0 reaches localhost on Linux)
BLOCKED.addSubnet("10.0.0.0", 8, "ipv4"); // private
BLOCKED.addSubnet("100.64.0.0", 10, "ipv4"); // carrier-grade NAT
BLOCKED.addSubnet("127.0.0.0", 8, "ipv4"); // loopback
BLOCKED.addSubnet("169.254.0.0", 16, "ipv4"); // link-local, incl. cloud metadata
BLOCKED.addSubnet("172.16.0.0", 12, "ipv4"); // private (incl. Docker's default bridge)
BLOCKED.addSubnet("192.0.0.0", 24, "ipv4"); // IETF protocol assignments
BLOCKED.addSubnet("192.168.0.0", 16, "ipv4"); // private
BLOCKED.addSubnet("198.18.0.0", 15, "ipv4"); // benchmarking
BLOCKED.addSubnet("224.0.0.0", 3, "ipv4"); // multicast, reserved, broadcast
BLOCKED.addSubnet("::", 127, "ipv6"); // unspecified + loopback (::1)
// No rule for IPv4-mapped IPv6 (::ffff:0:0/96): BlockList already checks
// e.g. [::ffff:127.0.0.1] against the IPv4 rules above, and such a rule would
// match EVERY IPv4 address, since BlockList treats IPv4 as mapped IPv6.
BLOCKED.addSubnet("64:ff9b::", 96, "ipv6"); // NAT64 (wraps an IPv4 address)
BLOCKED.addSubnet("fc00::", 7, "ipv6"); // unique local (IPv6 "private")
BLOCKED.addSubnet("fe80::", 10, "ipv6"); // link-local
BLOCKED.addSubnet("ff00::", 8, "ipv6"); // multicast

/** True only if every address `hostname` resolves to is public. */
export async function isPublicHostname(hostname: string): Promise<boolean> {
  // URL.hostname keeps the brackets around IPv6 literals: "[::1]".
  const host = hostname.replace(/^\[(.*)\]$/, "$1");
  try {
    // `all: true`: a name can have several A/AAAA records. If ANY of them is
    // private we refuse, because we don't control which one Chromium picks.
    // For an IP literal, lookup() simply returns the IP itself.
    // lookup() uses the OS resolver (getaddrinfo, honours /etc/hosts), i.e.
    // the same answer Chromium gets, unlike dns.resolve() which skips hosts.
    const addresses = await lookup(host, { all: true, verbatim: true });
    return (
      addresses.length > 0 &&
      addresses.every((a) => !BLOCKED.check(a.address, a.family === 6 ? "ipv6" : "ipv4"))
    );
  } catch {
    return false; // Unresolvable: nothing useful to test, and fail closed.
  }
}

/**
 * Pre-flight check for a user-submitted target URL. Returns an error message
 * for the API response, or null if the URL is safe to hand to Chromium.
 */
export async function checkTargetUrl(rawUrl: string): Promise<string | null> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return "Target URL is not a valid URL.";
  }
  // Only web pages: blocks file:// (read the server's disk), chrome://,
  // data:, javascript: and friends.
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return "Target URL must start with http:// or https://.";
  }
  if (url.username || url.password) {
    return "Target URL must not contain credentials.";
  }
  if (!(await isPublicHostname(url.hostname))) {
    return "Target URL must resolve to a public internet address (private, loopback, link-local and unresolvable hosts are blocked).";
  }
  return null;
}
