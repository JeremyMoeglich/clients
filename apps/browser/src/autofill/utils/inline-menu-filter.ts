import { InlineMenuCipherData } from "../background/abstractions/overlay.background";

export type InlineMenuCipherLabels = {
  /** The text that identifies the account, typically the username. */
  primary: string;
  /** Supporting text, typically the name of the vault item. */
  secondary: string;
};

export type InlineMenuMatchRange = [start: number, end: number];

const diacriticsPattern = /[̀-ͯ]/g;

/**
 * Lowercases and strips diacritics so that "José" is found by typing "jose".
 * Characters are mapped one to one for the scripts this matters to, which keeps
 * the match offsets usable against the original text.
 */
function normalize(text: string): string {
  const normalized = text.normalize("NFD").replace(diacriticsPattern, "").toLowerCase();
  return normalized.length === text.length ? normalized : text.toLowerCase();
}

function getQueryTokens(query: string): string[] {
  return normalize(query.trim()).split(/\s+/).filter(Boolean);
}

/**
 * Resolves the two pieces of text shown for a cipher within the inline menu. Logins lead
 * with the username because that is what tells two accounts for the same site apart.
 */
export function getInlineMenuCipherLabels(cipher: InlineMenuCipherData): InlineMenuCipherLabels {
  const name = cipher.name || "";

  if (cipher.login) {
    const username = cipher.login.username || cipher.login.passkey?.userName || "";
    return username ? { primary: username, secondary: name } : { primary: name, secondary: "" };
  }

  if (cipher.identity) {
    const identityText = cipher.identity.username || cipher.identity.fullName || "";
    return identityText
      ? { primary: identityText, secondary: name }
      : { primary: name, secondary: "" };
  }

  return { primary: name, secondary: cipher.card || "" };
}

/**
 * Scores how well a single token matches a piece of text. A higher score is a better
 * match and a score of 0 means that the token was not found.
 */
function scoreToken(text: string, token: string): number {
  const index = text.indexOf(token);
  if (index === -1) {
    return 0;
  }

  if (index === 0) {
    return text.length === token.length ? 4 : 3;
  }

  return /[^a-z0-9]/.test(text[index - 1]) ? 2 : 1;
}

function scoreCipher(cipher: InlineMenuCipherData, tokens: string[]): number {
  const labels = getInlineMenuCipherLabels(cipher);
  const primary = normalize(labels.primary);
  const secondary = normalize(labels.secondary);

  let score = 0;
  for (const token of tokens) {
    // The account identifier always outranks the name of the item.
    const tokenScore = Math.max(scoreToken(primary, token) * 10, scoreToken(secondary, token));
    if (!tokenScore) {
      return 0;
    }

    score += tokenScore;
  }

  return score;
}

/**
 * Narrows the passed ciphers down to those matching what was typed into the focused field.
 * Every whitespace separated term has to appear in either the username or the name of the
 * item. The best matches are returned first and ties keep their incoming order.
 *
 * @param ciphers - The ciphers that are available to the inline menu.
 * @param query - The text typed into the focused field.
 */
export function filterInlineMenuCiphers(
  ciphers: InlineMenuCipherData[],
  query: string | null | undefined,
): InlineMenuCipherData[] {
  const tokens = getQueryTokens(query || "");
  if (!tokens.length) {
    return ciphers;
  }

  return ciphers
    .map((cipher, index) => ({ cipher, index, score: scoreCipher(cipher, tokens) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ cipher }) => cipher);
}

/**
 * Narrows the passed ciphers down to the logins of a single account. This is used on the
 * fields of a form that already says which account is being signed in to, as is the case on
 * the password step of a sign in that asked for the username first.
 *
 * The username has to match in full. When no login has that username the ciphers are
 * returned as they are, since the form may identify the account by something other than
 * what was saved as its username.
 *
 * @param ciphers - The ciphers that are available to the inline menu.
 * @param username - The username that the form identifies the account by.
 */
export function narrowInlineMenuCiphersToUsername(
  ciphers: InlineMenuCipherData[],
  username: string | null | undefined,
): InlineMenuCipherData[] {
  const normalizedUsername = normalize((username || "").trim());
  if (!normalizedUsername) {
    return ciphers;
  }

  const accountCiphers = ciphers.filter(
    (cipher) =>
      !!cipher.login && normalize((cipher.login.username || "").trim()) === normalizedUsername,
  );

  return accountCiphers.length ? accountCiphers : ciphers;
}

/**
 * Finds the parts of the text that match the query so that they can be emphasized.
 * The returned ranges are sorted and do not overlap.
 *
 * @param text - The text that is shown to the user.
 * @param query - The text typed into the focused field.
 */
export function getInlineMenuMatchRanges(
  text: string,
  query: string | null | undefined,
): InlineMenuMatchRange[] {
  const tokens = getQueryTokens(query || "");
  if (!tokens.length || !text) {
    return [];
  }

  const normalizedText = normalize(text);
  const ranges: InlineMenuMatchRange[] = [];
  for (const token of tokens) {
    const index = normalizedText.indexOf(token);
    if (index !== -1) {
      ranges.push([index, index + token.length]);
    }
  }

  ranges.sort((a, b) => a[0] - b[0]);

  const mergedRanges: InlineMenuMatchRange[] = [];
  for (const range of ranges) {
    const previousRange = mergedRanges[mergedRanges.length - 1];
    if (previousRange && range[0] <= previousRange[1]) {
      previousRange[1] = Math.max(previousRange[1], range[1]);
      continue;
    }

    mergedRanges.push([range[0], range[1]]);
  }

  return mergedRanges;
}
