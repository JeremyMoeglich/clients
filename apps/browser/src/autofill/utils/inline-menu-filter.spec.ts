import { mock } from "jest-mock-extended";

import { CipherType } from "@bitwarden/common/vault/enums";

import { InlineMenuCipherData } from "../background/abstractions/overlay.background";

import {
  filterInlineMenuCiphers,
  getInlineMenuCipherLabels,
  getInlineMenuMatchRanges,
  narrowInlineMenuCiphersToUsername,
} from "./inline-menu-filter";

function createLogin(id: string, name: string, username: string): InlineMenuCipherData {
  return mock<InlineMenuCipherData>({
    id,
    name,
    type: CipherType.Login,
    login: { username, passkey: null },
    card: undefined,
    identity: undefined,
  });
}

describe("inline menu filter", () => {
  const work = createLogin("work", "GitHub", "jeremy@work.example");
  const personal = createLogin("personal", "GitHub", "jmoeglich");
  const bot = createLogin("bot", "Jeremy's deploy bot", "ci-runner");
  const ciphers = [work, personal, bot];

  describe("getInlineMenuCipherLabels", () => {
    it("leads with the username of a login", () => {
      expect(getInlineMenuCipherLabels(work)).toEqual({
        primary: "jeremy@work.example",
        secondary: "GitHub",
      });
    });

    it("falls back to the username of the passkey", () => {
      const cipher = mock<InlineMenuCipherData>({
        name: "GitHub",
        login: { username: "", passkey: { rpName: "github.com", userName: "passkey-user" } },
        card: undefined,
        identity: undefined,
      });

      expect(getInlineMenuCipherLabels(cipher).primary).toBe("passkey-user");
    });

    it("leads with the name of a login that has no username", () => {
      expect(getInlineMenuCipherLabels(createLogin("id", "GitHub", ""))).toEqual({
        primary: "GitHub",
        secondary: "",
      });
    });

    it("leads with the name of a card", () => {
      const cipher = mock<InlineMenuCipherData>({
        name: "Travel card",
        login: undefined,
        identity: undefined,
        card: "Visa, *4242",
      });

      expect(getInlineMenuCipherLabels(cipher)).toEqual({
        primary: "Travel card",
        secondary: "Visa, *4242",
      });
    });

    it("leads with the username of an identity", () => {
      const cipher = mock<InlineMenuCipherData>({
        name: "Personal",
        login: undefined,
        card: undefined,
        identity: { fullName: "Jeremy Example", username: "jeremy@home.example" },
      });

      expect(getInlineMenuCipherLabels(cipher)).toEqual({
        primary: "jeremy@home.example",
        secondary: "Personal",
      });
    });
  });

  describe("filterInlineMenuCiphers", () => {
    it.each(["", "   ", null, undefined])("returns every cipher for the query %p", (query) => {
      expect(filterInlineMenuCiphers(ciphers, query)).toBe(ciphers);
    });

    it("finds the ciphers whose username contains the query", () => {
      expect(filterInlineMenuCiphers(ciphers, "moeg")).toEqual([personal]);
    });

    it("ignores the casing of the query", () => {
      expect(filterInlineMenuCiphers(ciphers, "JMoeG")).toEqual([personal]);
    });

    it("finds the ciphers whose name contains the query", () => {
      expect(filterInlineMenuCiphers(ciphers, "deploy")).toEqual([bot]);
    });

    it("ranks a match on the username ahead of a match on the name", () => {
      expect(filterInlineMenuCiphers([bot, work], "jeremy")).toEqual([work, bot]);
    });

    it("ranks a username starting with the query ahead of one that contains it", () => {
      const contains = createLogin("contains", "Site", "the.jm");
      const startsWith = createLogin("startsWith", "Site", "jmoeglich");

      expect(filterInlineMenuCiphers([contains, startsWith], "jm")).toEqual([startsWith, contains]);
    });

    it("keeps the incoming order between equally good matches", () => {
      const first = createLogin("first", "Site", "jeremy.one");
      const second = createLogin("second", "Site", "jeremy.two");

      expect(filterInlineMenuCiphers([first, second], "jeremy")).toEqual([first, second]);
    });

    it("requires every term of the query to match", () => {
      expect(filterInlineMenuCiphers(ciphers, "jeremy github")).toEqual([work]);
      expect(filterInlineMenuCiphers(ciphers, "jeremy gitlab")).toEqual([]);
    });

    it("returns nothing when no cipher matches", () => {
      expect(filterInlineMenuCiphers(ciphers, "nobody")).toEqual([]);
    });

    it("matches text regardless of its diacritics", () => {
      const cipher = createLogin("id", "Site", "josé");

      expect(filterInlineMenuCiphers([cipher], "jose")).toEqual([cipher]);
    });
  });

  describe("narrowInlineMenuCiphersToUsername", () => {
    it.each(["", "  ", null, undefined])("returns every cipher for the username %p", (username) => {
      expect(narrowInlineMenuCiphersToUsername(ciphers, username)).toBe(ciphers);
    });

    it("returns the logins of the account with that username", () => {
      expect(narrowInlineMenuCiphersToUsername(ciphers, "jmoeglich")).toEqual([personal]);
    });

    it("ignores the casing of and the space around the username", () => {
      expect(narrowInlineMenuCiphersToUsername(ciphers, " JMoeglich ")).toEqual([personal]);
    });

    it("returns every login that was saved with that username", () => {
      const second = createLogin("second", "GitHub (old password)", "jmoeglich");

      expect(narrowInlineMenuCiphersToUsername([...ciphers, second], "jmoeglich")).toEqual([
        personal,
        second,
      ]);
    });

    it("does not settle for a username that only matches in part", () => {
      expect(narrowInlineMenuCiphersToUsername(ciphers, "jmoeg")).toBe(ciphers);
    });

    it("returns every cipher when no login has that username", () => {
      expect(narrowInlineMenuCiphersToUsername(ciphers, "someone-else")).toBe(ciphers);
    });
  });

  describe("getInlineMenuMatchRanges", () => {
    it("returns nothing without a query", () => {
      expect(getInlineMenuMatchRanges("jeremy", "")).toEqual([]);
    });

    it("returns nothing when the text does not contain the query", () => {
      expect(getInlineMenuMatchRanges("jeremy", "x")).toEqual([]);
    });

    it("returns the range of the match", () => {
      expect(getInlineMenuMatchRanges("Jeremy@work.example", "work")).toEqual([[7, 11]]);
    });

    it("returns a range for each term in the order they appear in the text", () => {
      expect(getInlineMenuMatchRanges("jeremy@work.example", "work jer")).toEqual([
        [0, 3],
        [7, 11],
      ]);
    });

    it("merges the ranges that overlap", () => {
      expect(getInlineMenuMatchRanges("jeremy", "jere remy")).toEqual([[0, 6]]);
    });
  });
});
