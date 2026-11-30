import { UriMatchStrategy } from "@bitwarden/common/models/domain/domain-service";
import { CipherType } from "@bitwarden/common/vault/enums";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { LoginUriView } from "@bitwarden/common/vault/models/view/login-uri.view";
import { LoginView } from "@bitwarden/common/vault/models/view/login.view";

import { rankCiphersForUrl } from "./inline-menu-cipher-ranking";

function createLogin(name: string, ...uris: string[]): CipherView {
  const cipher = new CipherView();
  cipher.name = name;
  cipher.type = CipherType.Login;
  cipher.login = new LoginView();
  cipher.login.uris = uris.map((uri) => {
    const loginUri = new LoginUriView();
    loginUri.uri = uri;
    return loginUri;
  });

  return cipher;
}

function names(ciphers: CipherView[]) {
  return ciphers.map((cipher) => cipher.name);
}

describe("rankCiphersForUrl", () => {
  it("returns the ciphers untouched when the url has no host", () => {
    const ciphers = [createLogin("a", "https://example.com")];

    expect(rankCiphersForUrl(ciphers, "about:blank")).toBe(ciphers);
  });

  it("places the logins saved for the host ahead of those sharing its base domain", () => {
    const ciphers = [
      createLogin("accounts", "https://accounts.example.com"),
      createLogin("mail", "https://mail.example.com/inbox"),
    ];

    expect(names(rankCiphersForUrl(ciphers, "https://mail.example.com/login"))).toEqual([
      "mail",
      "accounts",
    ]);
  });

  it("keeps the incoming order between equally specific logins", () => {
    const ciphers = [
      createLogin("first", "https://example.com/a"),
      createLogin("second", "https://example.com/b"),
    ];

    expect(names(rankCiphersForUrl(ciphers, "https://example.com"))).toEqual(["first", "second"]);
  });

  it("keeps the logins saved for another port of a registrable domain, ranked last", () => {
    const ciphers = [
      createLogin("other port", "https://example.com:8443"),
      createLogin("related", "https://sso.example.com"),
      createLogin("same host", "https://example.com"),
    ];

    expect(names(rankCiphersForUrl(ciphers, "https://example.com/login"))).toEqual([
      "same host",
      "related",
      "other port",
    ]);
  });

  it.each([
    ["localhost", "http://localhost:3000/login", "http://localhost:3000", "http://localhost:8080"],
    ["an IPv4 address", "http://192.168.1.10:8443", "192.168.1.10:8443", "192.168.1.10:9000"],
    ["a single label host", "http://nas:5000", "http://nas:5000", "http://nas:5001"],
    ["a localhost subdomain", "http://app.localhost:3000", "app.localhost:3000", "app.localhost:1"],
  ])("leaves out the logins saved for another port of %s", (_, url, samePort, otherPort) => {
    const ciphers = [createLogin("other", otherPort), createLogin("same", samePort)];

    expect(names(rankCiphersForUrl(ciphers, url))).toEqual(["same"]);
  });

  it("keeps the logins saved for localhost without naming a port", () => {
    const ciphers = [
      createLogin("generic", "http://localhost"),
      createLogin("other", "http://localhost:8080"),
      createLogin("same", "http://localhost:3000"),
    ];

    expect(names(rankCiphersForUrl(ciphers, "http://localhost:3000"))).toEqual(["same", "generic"]);
  });

  it("keeps a login that also has a uri for the port of the page", () => {
    const ciphers = [createLogin("both", "http://localhost:8080", "http://localhost:3000")];

    expect(names(rankCiphersForUrl(ciphers, "http://localhost:3000"))).toEqual(["both"]);
  });

  it("keeps the logins that matched localhost through a custom match rule", () => {
    const cipher = createLogin("regex", "^http://localhost:\\d+/admin");
    cipher.login.uris[0].match = UriMatchStrategy.RegularExpression;

    expect(names(rankCiphersForUrl([cipher], "http://localhost:3000/admin"))).toEqual(["regex"]);
  });

  it("places the ciphers that are not logins after the logins, in their incoming order", () => {
    const card = new CipherView();
    card.name = "card";
    card.type = CipherType.Card;
    const identity = new CipherView();
    identity.name = "identity";
    identity.type = CipherType.Identity;

    const ciphers = [card, createLogin("login", "https://example.com"), identity];

    expect(names(rankCiphersForUrl(ciphers, "https://example.com"))).toEqual([
      "login",
      "card",
      "identity",
    ]);
  });
});
