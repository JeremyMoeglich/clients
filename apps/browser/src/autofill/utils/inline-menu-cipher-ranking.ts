import { Utils } from "@bitwarden/common/platform/misc/utils";
import { CipherType } from "@bitwarden/common/vault/enums";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";

/**
 * How closely a login is tied to the page it is being suggested on.
 */
const UrlSpecificity = {
  /** Matched through the base domain, an equivalent domain or a custom match rule. */
  Related: 1,
  /** Saved for the same hostname without naming a port. */
  SameHostname: 2,
  /** Saved for the same hostname and port. */
  SameHost: 3,
  /** Saved for the same hostname, but for a different port. */
  OtherPort: 0,
} as const;

const ipv4Pattern = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * Identifies hosts that are not registrable domains. Base domain matching cannot tell the
 * services on such a host apart, which means that every login saved for `localhost` matches
 * every other `localhost` page. For these hosts the port is what identifies the site.
 */
function isPortSignificantHostname(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    !hostname.includes(".") ||
    hostname.includes(":") ||
    ipv4Pattern.test(hostname)
  );
}

function getLoginUrlSpecificity(cipher: CipherView, host: string, hostname: string): number {
  // Only the uris saved for this hostname say something about the port. A login that
  // matched through any other uri is related to the page, whatever its remaining uris are.
  let specificity: number | null = null;

  const loginUris = cipher.login?.uris;
  for (const loginUri of Array.isArray(loginUris) ? loginUris : []) {
    const uriHostname = loginUri.hostname;
    if (!uriHostname || uriHostname !== hostname) {
      continue;
    }

    const uriHost = loginUri.host;
    let uriSpecificity: number = UrlSpecificity.OtherPort;
    if (uriHost === host) {
      uriSpecificity = UrlSpecificity.SameHost;
    } else if (uriHost === uriHostname) {
      uriSpecificity = UrlSpecificity.SameHostname;
    }

    specificity = specificity === null ? uriSpecificity : Math.max(specificity, uriSpecificity);
  }

  return specificity ?? UrlSpecificity.Related;
}

/**
 * Orders the logins that match a page so that the ones saved for exactly that host come
 * first, ahead of logins that only share its base domain. The incoming order is kept
 * between logins that are equally specific.
 *
 * On hosts where the port identifies the site, such as `localhost` or an IP address, logins
 * that were saved for a different port are left out entirely.
 *
 * @param ciphers - The ciphers that matched the url, in their preferred order.
 * @param url - The url of the page that the ciphers are suggested on.
 */
export function rankCiphersForUrl(ciphers: CipherView[], url: string): CipherView[] {
  const host = Utils.getHost(url);
  const hostname = Utils.getHostname(url);
  if (!host || !hostname) {
    return ciphers;
  }

  const dropOtherPorts = isPortSignificantHostname(hostname);
  const rankedLogins: { cipher: CipherView; specificity: number; index: number }[] = [];
  const otherCiphers: CipherView[] = [];

  ciphers.forEach((cipher, index) => {
    if (cipher.type !== CipherType.Login) {
      otherCiphers.push(cipher);
      return;
    }

    const specificity = getLoginUrlSpecificity(cipher, host, hostname);
    if (specificity === UrlSpecificity.OtherPort && dropOtherPorts) {
      return;
    }

    rankedLogins.push({ cipher, specificity, index });
  });

  rankedLogins.sort((a, b) => b.specificity - a.specificity || a.index - b.index);

  return rankedLogins.map(({ cipher }) => cipher).concat(otherCiphers);
}
