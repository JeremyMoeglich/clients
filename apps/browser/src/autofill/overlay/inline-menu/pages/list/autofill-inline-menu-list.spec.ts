import { mock } from "jest-mock-extended";

import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { ThemeTypes } from "@bitwarden/common/platform/enums";
import { CipherRepromptType, CipherType } from "@bitwarden/common/vault/enums";

import { BrowserApi } from "../../../../../platform/browser/browser-api";
import { InlineMenuCipherData } from "../../../../background/abstractions/overlay.background";
import { InlineMenuFillTypes } from "../../../../enums/autofill-overlay.enum";
import {
  createAutofillOverlayCipherDataMock,
  createInitAutofillInlineMenuListMessageMock,
} from "../../../../spec/autofill-mocks";
import { flushPromises, postWindowMessage } from "../../../../spec/testing-utils";
import { EventSecurity } from "../../../../utils/event-security";

import { AutofillInlineMenuList } from "./autofill-inline-menu-list";

describe("AutofillInlineMenuList", () => {
  const generatedPassword = "generatedPassword!1";
  globalThis.customElements.define("autofill-inline-menu-list", AutofillInlineMenuList);
  global.ResizeObserver = jest.fn().mockImplementation(() => ({
    observe: jest.fn(),
    unobserve: jest.fn(),
    disconnect: jest.fn(),
  }));

  let autofillInlineMenuList: AutofillInlineMenuList;
  const portKey: string = "inlineMenuListPortKey";
  const token = "test-token";
  const expectedOrigin = BrowserApi.getRuntimeURL("")?.slice(0, -1) || "chrome-extension://id";
  const events: { eventName: any; callback: any }[] = [];

  const work = createAutofillOverlayCipherDataMock(1, {
    name: "Example",
    login: { username: "jeremy@work.example", passkey: null },
  });
  const personal = createAutofillOverlayCipherDataMock(2, {
    name: "Example",
    login: { username: "jmoeglich", passkey: null },
  });
  const admin = createAutofillOverlayCipherDataMock(3, {
    name: "Example admin console",
    login: { username: "root", passkey: null },
  });

  const getContainer = () => autofillInlineMenuList["inlineMenuListContainer"];
  const getRows = () =>
    Array.from(getContainer().querySelectorAll<HTMLElement>(".inline-menu-list-actions-item"));
  const getFillButtons = () =>
    Array.from(getContainer().querySelectorAll<HTMLButtonElement>(".fill-cipher-button"));
  const getRowText = (row: HTMLElement, className: string) =>
    row.querySelector(`.${className}`)?.textContent ?? null;
  const expectPostedToParent = (message: Record<string, unknown>) =>
    expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
      { portKey, ...message, token },
      expectedOrigin,
    );
  const expectNotPostedToParent = (command: string) =>
    expect(globalThis.parent.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ command }),
      expectedOrigin,
    );
  const postListMessage = async (message: Record<string, unknown>) => {
    postWindowMessage({ portKey, token, ...message });
    await flushPromises();
  };

  /**
   * Initializes the list and lets it know that its stylesheet has loaded, which is what
   * it waits on before rendering anything.
   */
  const initList = async (customFields: Record<string, unknown> = {}) => {
    postWindowMessage(createInitAutofillInlineMenuListMessageMock({ portKey, ...customFields }));
    await flushPromises();
    autofillInlineMenuList["shadowDom"].querySelector("link")?.dispatchEvent(new Event("load"));
    await flushPromises();
  };

  beforeEach(() => {
    jest.spyOn(EventSecurity, "isEventTrusted").mockReturnValue(true);
    const oldEv = globalThis.addEventListener;
    globalThis.addEventListener = (eventName: any, callback: any) => {
      events.push({ eventName, callback });
      oldEv.call(globalThis, eventName, callback);
    };
    document.documentElement.className = "";
    document.body.innerHTML = `<autofill-inline-menu-list></autofill-inline-menu-list>`;
    autofillInlineMenuList = document.querySelector(
      "autofill-inline-menu-list",
    ) as AutofillInlineMenuList;
    jest.spyOn(globalThis.parent, "postMessage");
  });

  afterEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();
    events.forEach(({ eventName, callback }) => {
      globalThis.removeEventListener(eventName, callback);
    });
  });

  describe("initializing the list", () => {
    it("renders nothing until the stylesheet has loaded", async () => {
      postWindowMessage(createInitAutofillInlineMenuListMessageMock({ portKey }));
      await flushPromises();

      expect(getContainer().children.length).toBe(0);

      autofillInlineMenuList["shadowDom"].querySelector("link")?.dispatchEvent(new Event("load"));
      await flushPromises();

      expect(getRows().length).toBe(8);
    });

    it("renders regardless when the stylesheet takes too long to load", async () => {
      jest.useFakeTimers();
      postWindowMessage(createInitAutofillInlineMenuListMessageMock({ portKey }));
      await flushPromises();

      jest.advanceTimersByTime(250);
      await flushPromises();

      expect(getRows().length).toBe(8);
    });

    it("observes the size of its content once it has rendered", async () => {
      await initList();

      expect(autofillInlineMenuList["resizeObserver"].observe).toHaveBeenCalledWith(getContainer());
    });

    it.each([
      [ThemeTypes.Light, "theme_light"],
      [ThemeTypes.Dark, "theme_dark"],
    ])("applies the %s theme", async (theme, themeClass) => {
      await initList({ theme });

      expect(getContainer().classList.contains(themeClass)).toBe(true);
      expect(document.documentElement.classList.contains(themeClass)).toBe(true);
    });

    it("resolves the system theme to the preferred color scheme", async () => {
      globalThis.matchMedia = jest.fn().mockReturnValue({ matches: true });

      await initList({ theme: ThemeTypes.System });

      expect(getContainer().classList.contains("theme_dark")).toBe(true);
    });
  });

  describe("the locked view", () => {
    beforeEach(async () => {
      await initList({ authStatus: AuthenticationStatus.Locked });
    });

    it("offers to unlock the vault instead of listing any ciphers", () => {
      expect(getRows().length).toBe(0);
      expect(getContainer().querySelector("#unlock-button")?.textContent).toBe("unlockAccount");
    });

    it("allows the user to unlock the vault", () => {
      getContainer().querySelector<HTMLButtonElement>("#unlock-button")?.click();

      expectPostedToParent({ command: "unlockVault" });
    });

    it("ignores a click that did not originate from the user", () => {
      jest.spyOn(EventSecurity, "isEventTrusted").mockReturnValue(false);

      getContainer().querySelector<HTMLButtonElement>("#unlock-button")?.click();

      expectNotPostedToParent("unlockVault");
    });

    it("does not list the ciphers that the filter matches", async () => {
      await postListMessage({ command: "updateAutofillInlineMenuListFilter", filterQuery: "j" });

      expect(getRows().length).toBe(0);
      expect(getContainer().querySelector("#unlock-button")).not.toBeNull();
    });
  });

  describe("the save login view", () => {
    it("offers to save the login that was entered", async () => {
      await initList({ showSaveLoginMenu: true });

      const saveLoginButton = getContainer().querySelector<HTMLButtonElement>(".save-login");
      saveLoginButton?.click();

      expect(getRows().length).toBe(0);
      expectPostedToParent({ command: "addNewVaultItem", addNewCipherType: CipherType.Login });
    });

    it("replaces the ciphers when the background asks for it", async () => {
      await initList();

      await postListMessage({ command: "showSaveLoginInlineMenuList" });

      expect(getRows().length).toBe(0);
      expect(getContainer().querySelector(".save-login")).not.toBeNull();
    });

    it("stays in place while the vault is locked", async () => {
      await initList({ authStatus: AuthenticationStatus.Locked });

      await postListMessage({ command: "showSaveLoginInlineMenuList" });

      expect(getContainer().querySelector(".save-login")).toBeNull();
    });
  });

  describe("the password generator view", () => {
    beforeEach(async () => {
      await initList({ generatedPassword });
    });

    it("shows the generated password with its characters set apart by type", () => {
      const password = getContainer().querySelector(".colorized-password");

      expect(password?.textContent).toBe(generatedPassword);
      expect(password?.querySelectorAll(".password-letter").length).toBe(17);
      expect(password?.querySelectorAll(".password-number").length).toBe(1);
      expect(password?.querySelectorAll(".password-special").length).toBe(1);
    });

    it("fills the generated password", () => {
      getContainer().querySelector<HTMLButtonElement>(".fill-generated-password-button")?.click();

      expectPostedToParent({ command: "fillGeneratedPassword" });
    });

    it("regenerates the password", () => {
      getContainer()
        .querySelector<HTMLButtonElement>(".refresh-generated-password-button")
        ?.click();

      expectPostedToParent({ command: "refreshGeneratedPassword" });
    });

    it("ignores clicks that did not originate from the user", () => {
      jest.spyOn(EventSecurity, "isEventTrusted").mockReturnValue(false);

      getContainer().querySelector<HTMLButtonElement>(".fill-generated-password-button")?.click();
      getContainer()
        .querySelector<HTMLButtonElement>(".refresh-generated-password-button")
        ?.click();

      expectNotPostedToParent("fillGeneratedPassword");
      expectNotPostedToParent("refreshGeneratedPassword");
    });

    it("swaps in a regenerated password without rebuilding the view", async () => {
      const fillButton = getContainer().querySelector(".fill-generated-password-button");

      await postListMessage({
        command: "updateAutofillInlineMenuGeneratedPassword",
        generatedPassword: "another-Password2",
      });

      expect(getContainer().querySelector(".colorized-password")?.textContent).toBe(
        "another-Password2",
      );
      expect(getContainer().querySelector(".fill-generated-password-button")).toBe(fillButton);
    });

    it("ignores an update that does not carry a password", async () => {
      await postListMessage({ command: "updateAutofillInlineMenuGeneratedPassword" });

      expect(getContainer().querySelector(".colorized-password")?.textContent).toBe(
        generatedPassword,
      );
    });
  });

  describe("the password generator view replacing the ciphers", () => {
    it("builds the password generator when it is not being shown yet", async () => {
      await initList({ ciphers: [work] });

      await postListMessage({
        command: "updateAutofillInlineMenuGeneratedPassword",
        generatedPassword,
      });

      expect(getRows().length).toBe(0);
      expect(getContainer().querySelector(".colorized-password")?.textContent).toBe(
        generatedPassword,
      );
    });

    it("leaves the locked view in place", async () => {
      await initList({ authStatus: AuthenticationStatus.Locked });

      await postListMessage({
        command: "updateAutofillInlineMenuGeneratedPassword",
        generatedPassword,
      });

      expect(getContainer().querySelector(".colorized-password")).toBeNull();
    });
  });

  describe("the list of ciphers", () => {
    it("renders a single line for each cipher that leads with its username", async () => {
      await initList({ ciphers: [work, personal] });

      expect(getRows().map((row) => getRowText(row, "cipher-name"))).toEqual([
        "jeremy@work.example",
        "jmoeglich",
      ]);
    });

    it("leaves out the name of the vault item when the listed logins share it", async () => {
      await initList({ ciphers: [work, personal] });

      expect(getRows().map((row) => getRowText(row, "cipher-subtitle"))).toEqual([null, null]);
    });

    it("shows the name of the vault item when it tells the listed logins apart", async () => {
      await initList({ ciphers: [work, admin] });

      expect(getRows().map((row) => getRowText(row, "cipher-subtitle"))).toEqual([
        "Example",
        "Example admin console",
      ]);
    });

    it("leads with the name of a login that has no username", async () => {
      const noUsername = createAutofillOverlayCipherDataMock(4, {
        name: "Example",
        login: { username: "", passkey: null },
      });

      await initList({ ciphers: [noUsername] });

      expect(getRowText(getRows()[0], "cipher-name")).toBe("Example");
    });

    it("describes each cipher to assistive technology", async () => {
      await initList({ ciphers: [work] });

      const fillButton = getFillButtons()[0];
      expect(fillButton.getAttribute("aria-label")).toBe("fillCredentialsFor Example");
      expect(fillButton.getAttribute("aria-description")).toBe("username: jeremy@work.example");
    });

    it("fills the cipher that the user clicks on", async () => {
      await initList({ ciphers: [work, personal] });

      getFillButtons()[1].click();

      expectPostedToParent({
        command: "fillAutofillInlineMenuCipher",
        inlineMenuCipherId: personal.id,
        usePasskey: false,
      });
    });

    it("opens the cipher that the user asks to view", async () => {
      await initList({ ciphers: [work, personal] });

      getRows()[0].querySelector<HTMLButtonElement>(".view-cipher-button")?.click();

      expectPostedToParent({ command: "viewSelectedCipher", inlineMenuCipherId: work.id });
    });

    it("ignores clicks that did not originate from the user", async () => {
      await initList({ ciphers: [work] });
      jest.spyOn(EventSecurity, "isEventTrusted").mockReturnValue(false);

      getFillButtons()[0].click();
      getRows()[0].querySelector<HTMLButtonElement>(".view-cipher-button")?.click();

      expectNotPostedToParent("fillAutofillInlineMenuCipher");
      expectNotPostedToParent("viewSelectedCipher");
    });

    it("keeps a press of the pointer from taking the focus away from the field", async () => {
      await initList({ ciphers: [work] });
      const mouseDownEvent = new MouseEvent("mousedown", { bubbles: true, cancelable: true });

      getFillButtons()[0].dispatchEvent(mouseDownEvent);

      expect(mouseDownEvent.defaultPrevented).toBe(true);
    });

    it("shows the favicon of a cipher and falls back to a generic icon if it fails to load", async () => {
      await initList({ ciphers: [work] });
      const favicon = getRows()[0].querySelector<HTMLImageElement>(".cipher-icon img");

      expect(favicon?.src).toBe("https://jest-testing-website.com/image.png");

      favicon?.dispatchEvent(new Event("error"));

      expect(getRows()[0].querySelector(".cipher-icon img")).toBeNull();
      expect(getRows()[0].querySelector(".cipher-icon svg")).not.toBeNull();
    });

    it("lists a card by its name along with its brand and number", async () => {
      const card = mock<InlineMenuCipherData>({
        id: "card",
        name: "Travel card",
        type: CipherType.Card,
        login: undefined,
        identity: undefined,
        card: "Visa, *4242",
        icon: { imageEnabled: true, image: "", fallbackImage: "", icon: "bwi-credit-card" },
      });

      await initList({ ciphers: [card], inlineMenuFillType: CipherType.Card });

      const row = getRows()[0];
      expect(getRowText(row, "cipher-name")).toBe("Travel card");
      expect(getRowText(row, "cipher-subtitle")).toBe("Visa, *4242");
      expect(row.querySelector(".fill-cipher-button")?.getAttribute("aria-description")).toBe(
        "Visa,  4242",
      );
    });

    it("lists an identity by what it would fill in", async () => {
      const identity = mock<InlineMenuCipherData>({
        id: "identity",
        name: "Personal",
        type: CipherType.Identity,
        login: undefined,
        card: undefined,
        identity: { fullName: "Jeremy Example", username: "" },
        icon: { imageEnabled: true, image: "", fallbackImage: "", icon: "bwi-id-card" },
      });

      await initList({ ciphers: [identity], inlineMenuFillType: CipherType.Identity });

      const row = getRows()[0];
      expect(getRowText(row, "cipher-name")).toBe("Jeremy Example");
      expect(getRowText(row, "cipher-subtitle")).toBe("Personal");
    });

    it("gives the scrollbar room of its own once there are more ciphers than fit", async () => {
      const scrollHeightSpy = jest
        .spyOn(HTMLElement.prototype, "scrollHeight", "get")
        .mockReturnValue(384);
      const clientHeightSpy = jest
        .spyOn(HTMLElement.prototype, "clientHeight", "get")
        .mockReturnValue(176);

      await initList();
      scrollHeightSpy.mockRestore();
      clientHeightSpy.mockRestore();

      expect(
        getContainer()
          .querySelector(".inline-menu-list-actions")
          ?.classList.contains("inline-menu-list-actions--scrollable"),
      ).toBe(true);
    });

    it("does not set room aside for a scrollbar when every cipher fits", async () => {
      await initList({ ciphers: [work, personal] });

      expect(
        getContainer()
          .querySelector(".inline-menu-list-actions")
          ?.classList.contains("inline-menu-list-actions--scrollable"),
      ).toBe(false);
    });

    it("replaces the ciphers when the background sends a new set", async () => {
      await initList({ ciphers: [work] });

      await postListMessage({
        command: "updateAutofillInlineMenuListCiphers",
        ciphers: [personal, admin],
      });

      expect(getRows().map((row) => getRowText(row, "cipher-name"))).toEqual(["jmoeglich", "root"]);
    });

    it("leaves the rows in place when the background sends the set that is already shown", async () => {
      await initList({ ciphers: [work, personal] });
      const rows = getRows();

      await postListMessage({
        command: "updateAutofillInlineMenuListCiphers",
        ciphers: [{ ...work }, { ...personal }],
      });

      expect(getRows()).toEqual(rows);
      expect(getRows()[0]).toBe(rows[0]);
    });
  });

  describe("a page without any matching ciphers", () => {
    it("renders nothing, which keeps the list out of sight", async () => {
      await initList({ ciphers: [] });

      expect(getContainer().children.length).toBe(0);
    });

    it("says so and offers to add an item when the user asked for the list directly", async () => {
      await initList({ ciphers: [], openedExplicitly: true });

      expect(getContainer().querySelector(".no-items")?.textContent).toBe("noItemsToShow");
      expect(getContainer().querySelector("#new-item-button")).not.toBeNull();
    });

    it.each([
      CipherType.Login,
      CipherType.Card,
      CipherType.Identity,
      InlineMenuFillTypes.PasswordGeneration,
    ])("adds an item of the type that fills the field (%s)", async (inlineMenuFillType) => {
      await initList({ ciphers: [], openedExplicitly: true, inlineMenuFillType });

      getContainer().querySelector<HTMLButtonElement>("#new-item-button")?.click();

      expectPostedToParent({ command: "addNewVaultItem", addNewCipherType: inlineMenuFillType });
    });

    it("shows up once the background reports that the user asked for the list", async () => {
      await initList({ ciphers: [] });

      await postListMessage({
        command: "updateAutofillInlineMenuListFilter",
        filterQuery: "",
        openedExplicitly: true,
      });

      expect(getContainer().querySelector("#new-item-button")).not.toBeNull();
    });
  });

  describe("offering to create an account", () => {
    it("only adds the new login action when the user asked for the list directly", async () => {
      await initList({ ciphers: [work], showInlineMenuAccountCreation: true });

      expect(getContainer().querySelector("#new-item-button")).toBeNull();

      await postListMessage({
        command: "updateAutofillInlineMenuListFilter",
        filterQuery: "",
        openedExplicitly: true,
      });

      expect(getRows().length).toBe(1);
      expect(getContainer().querySelector("#new-item-button")).not.toBeNull();
    });

    it("adds a login regardless of the type that fills the field", async () => {
      await initList({
        ciphers: [work],
        showInlineMenuAccountCreation: true,
        openedExplicitly: true,
        inlineMenuFillType: InlineMenuFillTypes.AccountCreationUsername,
      });

      getContainer().querySelector<HTMLButtonElement>("#new-item-button")?.click();

      expectPostedToParent({ command: "addNewVaultItem", addNewCipherType: CipherType.Login });
    });
  });

  describe("passkeys", () => {
    const passkey = createAutofillOverlayCipherDataMock(5, {
      name: "Example",
      login: {
        username: "jeremy@work.example",
        passkey: { rpName: "example.com", userName: "jeremy" },
      },
    });

    it("sets the passkeys apart from the passwords when both are offered", async () => {
      await initList({ ciphers: [passkey, personal], showPasskeysLabels: true });

      const listItems = Array.from(getContainer().querySelectorAll("li"));
      expect(listItems.map((item) => item.className.includes("heading"))).toEqual([
        true,
        false,
        true,
        false,
      ]);
    });

    it("keeps the passkeys together under their heading once the list is filtered", async () => {
      await initList({ ciphers: [personal, passkey], showPasskeysLabels: true, filterQuery: "j" });

      expect(
        getFillButtons().map((button) => button.querySelector(".cipher-badge") !== null),
      ).toEqual([true, false]);
    });

    it("does not add any headings when only passwords are offered", async () => {
      await initList({ ciphers: [work, personal], showPasskeysLabels: false });

      expect(getContainer().querySelector(".inline-menu-list-heading")).toBeNull();
    });

    it("shows that it is authenticating when a passkey is picked", async () => {
      jest.useFakeTimers();
      await initList({ ciphers: [passkey] });

      getFillButtons()[0].click();

      expectPostedToParent({
        command: "fillAutofillInlineMenuCipher",
        inlineMenuCipherId: passkey.id,
        usePasskey: true,
      });
      expect(getContainer().querySelector(".passkey-authenticating-loader")).not.toBeNull();
      expect(getRows().length).toBe(0);

      jest.advanceTimersByTime(4000);

      expectPostedToParent({ command: "checkAutofillInlineMenuButtonFocused" });
    });

    it("holds off on updates to the ciphers while it is authenticating", async () => {
      jest.useFakeTimers();
      await initList({ ciphers: [passkey] });
      getFillButtons()[0].click();

      await postListMessage({ command: "updateAutofillInlineMenuListCiphers", ciphers: [work] });

      expect(getRows().length).toBe(0);
    });
  });

  describe("verification codes", () => {
    const totp = createAutofillOverlayCipherDataMock(6, {
      name: "Example",
      login: {
        username: "jeremy@work.example",
        totp: "123456",
        totpField: true,
        totpCodeTimeInterval: 30,
        passkey: null,
      },
    });
    const withoutTotp = createAutofillOverlayCipherDataMock(7, {
      login: { username: "no-totp", totpField: true, passkey: null },
    });

    it("only lists the ciphers that have a code on a verification code field", async () => {
      await initList({ ciphers: [totp, withoutTotp] });

      expect(getRows().length).toBe(1);
      expect(getRowText(getRows()[0], "totp-code")).toBe("123 456");
      expect(getRowText(getRows()[0], "cipher-subtitle")).toBe("jeremy@work.example");
    });

    it("masks the code of a cipher that requires the master password", async () => {
      await initList({ ciphers: [{ ...totp, reprompt: CipherRepromptType.Password }] });

      expect(getRowText(getRows()[0], "totp-code")).toBe("●●●●●●");
    });

    it("counts down the time left on the code and flags it when it is about to expire", async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date(10_000));
      await initList({ ciphers: [totp] });
      jest.advanceTimersByTime(250);
      await flushPromises();
      const countdown = getContainer().querySelector(".totp-countdown");

      expect(countdown?.textContent).toBe("20");
      expect(countdown?.classList.contains("totp-countdown--expiring")).toBe(false);

      jest.advanceTimersByTime(14_000);

      expect(countdown?.textContent).toBe("6");
      expect(countdown?.classList.contains("totp-countdown--expiring")).toBe(true);
    });

    it("asks for fresh codes once a code has expired", async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date(28_000));
      await initList({ ciphers: [totp] });
      jest.advanceTimersByTime(250);
      await flushPromises();

      expectNotPostedToParent("refreshOverlayCiphers");

      jest.advanceTimersByTime(2000);

      expectPostedToParent({ command: "refreshOverlayCiphers" });
    });

    it("stops counting down once the ciphers are replaced", async () => {
      jest.useFakeTimers();
      await initList({ ciphers: [totp] });
      jest.advanceTimersByTime(250);
      await flushPromises();
      jest.spyOn(globalThis, "clearInterval");

      await postListMessage({ command: "updateAutofillInlineMenuListCiphers", ciphers: [work] });

      expect(globalThis.clearInterval).toHaveBeenCalled();
      expect(autofillInlineMenuList["totpCountdownInterval"]).toBeNull();
    });
  });

  describe("narrowing the list down to what was typed into the field", () => {
    const ciphers = [work, personal, admin];

    it("applies the text that was typed before the list opened", async () => {
      await initList({ ciphers, filterQuery: "jm" });

      expect(getRows().map((row) => getRowText(row, "cipher-name"))).toEqual(["jmoeglich"]);
    });

    it("applies the text as the user types", async () => {
      await initList({ ciphers });

      await postListMessage({ command: "updateAutofillInlineMenuListFilter", filterQuery: "j" });
      expect(getRows().length).toBe(2);

      await postListMessage({ command: "updateAutofillInlineMenuListFilter", filterQuery: "jm" });
      expect(getRows().map((row) => getRowText(row, "cipher-name"))).toEqual(["jmoeglich"]);
    });

    it("emphasizes the part of the username that matches", async () => {
      await initList({ ciphers, filterQuery: "work" });

      const username = getRows()[0].querySelector(".cipher-name");
      expect(username?.textContent).toBe("jeremy@work.example");
      expect(username?.querySelector("mark")?.textContent).toBe("work");
    });

    it("shows the name of a login that was only found through that name", async () => {
      await initList({ ciphers: [work, personal], filterQuery: "exam" });

      const [workRow, personalRow] = getRows();
      // matched through its username, so the shared name stays hidden
      expect(getRowText(workRow, "cipher-subtitle")).toBeNull();
      expect(getRowText(personalRow, "cipher-subtitle")).toBe("Example");
      expect(personalRow.querySelector(".cipher-subtitle mark")?.textContent).toBe("Exam");
    });

    it("renders nothing when no cipher matches, which keeps the list out of sight", async () => {
      await initList({ ciphers });

      await postListMessage({ command: "updateAutofillInlineMenuListFilter", filterQuery: "zz" });

      expect(getContainer().children.length).toBe(0);
    });

    it("does not offer to add an item for text that matches nothing", async () => {
      await initList({ ciphers, openedExplicitly: true });

      await postListMessage({
        command: "updateAutofillInlineMenuListFilter",
        filterQuery: "zz",
        openedExplicitly: true,
      });

      expect(getContainer().children.length).toBe(0);
    });

    it("lists every cipher again once the field is cleared", async () => {
      await initList({ ciphers, filterQuery: "jm" });

      await postListMessage({ command: "updateAutofillInlineMenuListFilter", filterQuery: "" });

      expect(getRows().length).toBe(3);
    });

    it("leaves the rows in place when the text does not change what is listed", async () => {
      await initList({ ciphers, filterQuery: "jm" });
      const row = getRows()[0];

      await postListMessage({ command: "updateAutofillInlineMenuListFilter", filterQuery: "jm" });

      expect(getRows()[0]).toBe(row);
    });
  });

  describe("a form that already holds the username", () => {
    const ciphers = [work, personal, admin];

    it("only offers the logins of that account", async () => {
      await initList({ ciphers, usernameHint: "jmoeglich" });

      expect(getRows().map((row) => getRowText(row, "cipher-name"))).toEqual(["jmoeglich"]);
    });

    it("offers every login when none of them has that username", async () => {
      await initList({ ciphers, usernameHint: "someone-else" });

      expect(getRows().length).toBe(3);
    });

    it("offers every login when the user asks for the list directly", async () => {
      await initList({ ciphers, usernameHint: "jmoeglich", openedExplicitly: true });

      expect(getRows().length).toBe(3);
    });

    it("follows the focus moving to a field of a form that holds the username", async () => {
      await initList({ ciphers });

      await postListMessage({
        command: "updateAutofillInlineMenuListFilter",
        filterQuery: "",
        usernameHint: "root",
      });
      expect(getRows().map((row) => getRowText(row, "cipher-name"))).toEqual(["root"]);

      await postListMessage({ command: "updateAutofillInlineMenuListFilter", filterQuery: "" });
      expect(getRows().length).toBe(3);
    });

    it("only offers the verification code of that account", async () => {
      const totpFor = (id: number, username: string) =>
        createAutofillOverlayCipherDataMock(id, {
          login: { username, totp: "123456", totpField: true, passkey: null },
        });

      await initList({
        ciphers: [totpFor(8, "jeremy@work.example"), totpFor(9, "jmoeglich")],
        usernameHint: "jmoeglich",
      });

      expect(getRows().length).toBe(1);
      expect(getRowText(getRows()[0], "cipher-subtitle")).toBe("jmoeglich");
    });
  });

  describe("operating the list from the focused field", () => {
    const ciphers = [work, personal, admin];
    const pressKey = (key: string) =>
      postListMessage({ command: "autofillInlineMenuListKeyboardCommand", key });
    const getActiveRowIndex = () => getRows().findIndex((row) => row.classList.contains("active"));

    beforeEach(async () => {
      await initList({ ciphers });
    });

    it("has nothing selected to begin with", () => {
      expect(getActiveRowIndex()).toBe(-1);
    });

    it("moves the selection down, wrapping around at the end", async () => {
      await pressKey("ArrowDown");
      expect(getActiveRowIndex()).toBe(0);

      await pressKey("ArrowDown");
      await pressKey("ArrowDown");
      expect(getActiveRowIndex()).toBe(2);

      await pressKey("ArrowDown");
      expect(getActiveRowIndex()).toBe(0);
    });

    it("moves the selection up, starting from the last item", async () => {
      await pressKey("ArrowUp");
      expect(getActiveRowIndex()).toBe(2);

      await pressKey("ArrowUp");
      expect(getActiveRowIndex()).toBe(1);
    });

    it("marks a single item as selected at a time", async () => {
      await pressKey("ArrowDown");
      await pressKey("ArrowDown");

      expect(getContainer().querySelectorAll(".active").length).toBe(1);
    });

    it("leaves the focus with the field", async () => {
      const focusSpy = jest.spyOn(getFillButtons()[0], "focus");

      await pressKey("ArrowDown");

      expect(focusSpy).not.toHaveBeenCalled();
    });

    it("fills the selected cipher when Enter is pressed", async () => {
      await pressKey("ArrowDown");
      await pressKey("ArrowDown");

      await pressKey("Enter");

      expectPostedToParent({
        command: "fillAutofillInlineMenuCipher",
        inlineMenuCipherId: personal.id,
        usePasskey: false,
      });
    });

    it("does nothing when Enter is pressed without a selection", async () => {
      await pressKey("Enter");

      expectNotPostedToParent("fillAutofillInlineMenuCipher");
    });

    it("clears the selection when the listed ciphers change", async () => {
      await pressKey("ArrowDown");

      await postListMessage({ command: "updateAutofillInlineMenuListFilter", filterQuery: "j" });

      expect(getActiveRowIndex()).toBe(-1);
    });

    it("reports how many items it holds and whether one of them is selected", async () => {
      expectPostedToParent({
        command: "updateAutofillInlineMenuListState",
        listState: { itemCount: 3, hasSelection: false },
      });

      await pressKey("ArrowDown");

      expectPostedToParent({
        command: "updateAutofillInlineMenuListState",
        listState: { itemCount: 3, hasSelection: true },
      });
    });

    it("reports that it holds nothing once no cipher matches", async () => {
      await postListMessage({ command: "updateAutofillInlineMenuListFilter", filterQuery: "zz" });

      expectPostedToParent({
        command: "updateAutofillInlineMenuListState",
        listState: { itemCount: 0, hasSelection: false },
      });
    });

    it("does not report a state that did not change", async () => {
      (globalThis.parent.postMessage as jest.Mock).mockClear();

      await postListMessage({ command: "updateAutofillInlineMenuListFilter", filterQuery: "e" });

      expectNotPostedToParent("updateAutofillInlineMenuListState");
    });
  });

  describe("operating the other views from the focused field", () => {
    const pressKey = (key: string) =>
      postListMessage({ command: "autofillInlineMenuListKeyboardCommand", key });

    it("unlocks the vault", async () => {
      await initList({ authStatus: AuthenticationStatus.Locked });

      await pressKey("ArrowDown");
      await pressKey("Enter");

      expectPostedToParent({ command: "unlockVault" });
    });

    it("moves between filling and regenerating the generated password", async () => {
      await initList({ generatedPassword });

      await pressKey("ArrowDown");
      await pressKey("ArrowDown");
      await pressKey("Enter");

      expectPostedToParent({ command: "refreshGeneratedPassword" });
    });

    it("reaches the new login action below the ciphers", async () => {
      await initList({
        ciphers: [work],
        showInlineMenuAccountCreation: true,
        openedExplicitly: true,
      });

      await pressKey("ArrowDown");
      await pressKey("ArrowDown");
      await pressKey("Enter");

      expectPostedToParent({ command: "addNewVaultItem", addNewCipherType: CipherType.Login });
    });
  });

  describe("operating the list while it holds the focus", () => {
    const pressKeyOn = (element: Element | null | undefined, code: string) =>
      element?.dispatchEvent(new KeyboardEvent("keydown", { code, bubbles: true }));

    beforeEach(async () => {
      await initList({ ciphers: [work, personal] });
    });

    it("focuses the first item and presents itself as a dialog", async () => {
      const focusSpy = jest.spyOn(getFillButtons()[0], "focus");

      await postListMessage({ command: "focusAutofillInlineMenuList" });

      expect(focusSpy).toHaveBeenCalled();
      expect(getContainer().getAttribute("role")).toBe("dialog");
      expect(getContainer().getAttribute("aria-modal")).toBe("true");
    });

    it("focuses the item that was selected from the field", async () => {
      await postListMessage({ command: "autofillInlineMenuListKeyboardCommand", key: "ArrowUp" });
      const focusSpy = jest.spyOn(getFillButtons()[1], "focus");

      await postListMessage({ command: "focusAutofillInlineMenuList" });

      expect(focusSpy).toHaveBeenCalled();
    });

    it("moves the focus to the next item on ArrowDown", () => {
      const focusSpy = jest.spyOn(getFillButtons()[1], "focus");

      pressKeyOn(getFillButtons()[0], "ArrowDown");

      expect(focusSpy).toHaveBeenCalled();
    });

    it("moves the focus to the previous item on ArrowUp, wrapping around", () => {
      const focusSpy = jest.spyOn(getFillButtons()[1], "focus");

      pressKeyOn(getFillButtons()[0], "ArrowUp");

      expect(focusSpy).toHaveBeenCalled();
    });

    it("moves the focus between filling and viewing a cipher", () => {
      const viewButton = getRows()[0].querySelector<HTMLButtonElement>(".view-cipher-button");
      const viewFocusSpy = jest.spyOn(viewButton as HTMLButtonElement, "focus");
      const fillFocusSpy = jest.spyOn(getFillButtons()[0], "focus");

      pressKeyOn(getFillButtons()[0], "ArrowRight");
      expect(viewFocusSpy).toHaveBeenCalled();

      pressKeyOn(viewButton, "ArrowLeft");
      expect(fillFocusSpy).toHaveBeenCalled();
    });

    it("ignores key presses that did not originate from the user", () => {
      jest.spyOn(EventSecurity, "isEventTrusted").mockReturnValue(false);
      const focusSpy = jest.spyOn(getFillButtons()[1], "focus");

      pressKeyOn(getFillButtons()[0], "ArrowDown");

      expect(focusSpy).not.toHaveBeenCalled();
    });
  });

  describe("checking whether the list holds the focus", () => {
    beforeEach(async () => {
      await initList({ ciphers: [work] });
    });

    it("does nothing while the list holds the focus", async () => {
      jest.spyOn(globalThis.document, "hasFocus").mockReturnValue(true);

      await postListMessage({ command: "checkAutofillInlineMenuListFocused" });

      expectNotPostedToParent("checkAutofillInlineMenuButtonFocused");
    });

    it("asks whether the button holds the focus when the list does not", async () => {
      jest.spyOn(globalThis.document, "hasFocus").mockReturnValue(false);

      await postListMessage({ command: "checkAutofillInlineMenuListFocused" });

      expectPostedToParent({ command: "checkAutofillInlineMenuButtonFocused" });
    });

    it("waits for the pointer to leave the list while it is being hovered", async () => {
      jest.spyOn(globalThis.document, "hasFocus").mockReturnValue(false);
      jest.spyOn(getContainer(), "querySelector").mockReturnValue(getContainer());

      await postListMessage({ command: "checkAutofillInlineMenuListFocused" });
      expectNotPostedToParent("checkAutofillInlineMenuButtonFocused");

      jest.spyOn(getContainer(), "querySelector").mockReturnValue(null);
      globalThis.document.dispatchEvent(new MouseEvent("mouseout"));

      expectPostedToParent({ command: "checkAutofillInlineMenuButtonFocused" });
    });
  });

  describe("reporting the size of the list", () => {
    const resize = (target: Element, width: number, height: number) => {
      jest
        .spyOn(getContainer(), "getBoundingClientRect")
        .mockReturnValue({ width, height } as DOMRect);
      autofillInlineMenuList["handleResizeObserver"]([
        { target },
      ] as unknown as ResizeObserverEntry[]);
    };

    beforeEach(async () => {
      await initList({ ciphers: [work] });
      (globalThis.parent.postMessage as jest.Mock).mockClear();
    });

    it("ignores resize entries whose target is not the list", () => {
      resize(mock<HTMLElement>(), 240, 40);

      expect(globalThis.parent.postMessage).not.toHaveBeenCalled();
    });

    it("reports both dimensions of its content, rounded up", () => {
      resize(getContainer(), 239.2, 39.5);

      expectPostedToParent({
        command: "updateAutofillInlineMenuListHeight",
        styles: { height: "40px", width: "240px" },
      });
    });

    it("never lets the list get narrower while it is open", () => {
      resize(getContainer(), 280, 104);
      resize(getContainer(), 220, 40);

      expectPostedToParent({
        command: "updateAutofillInlineMenuListHeight",
        styles: { height: "40px", width: "280px" },
      });
      expect(getContainer().style.minWidth).toBe("280px");
    });

    it("does not report a size that did not change", () => {
      resize(getContainer(), 280, 104);
      (globalThis.parent.postMessage as jest.Mock).mockClear();

      resize(getContainer(), 280, 104);

      expect(globalThis.parent.postMessage).not.toHaveBeenCalled();
    });

    it("reports that it takes up no room once it has nothing to show", () => {
      resize(getContainer(), 280, 104);
      resize(getContainer(), 0, 0);

      expectPostedToParent({
        command: "updateAutofillInlineMenuListHeight",
        styles: { height: "0px", width: "280px" },
      });
    });

    it("reports its size as soon as it has rendered, without waiting to be told of a resize", async () => {
      jest
        .spyOn(getContainer(), "getBoundingClientRect")
        .mockReturnValue({ width: 250, height: 92 } as DOMRect);

      await postListMessage({
        command: "updateAutofillInlineMenuListCiphers",
        ciphers: [work, personal, admin],
      });

      expectPostedToParent({
        command: "updateAutofillInlineMenuListHeight",
        styles: { height: "92px", width: "250px" },
      });
    });
  });

  describe("a field that takes the password", () => {
    const withoutPassword = createAutofillOverlayCipherDataMock(4, {
      name: "Example",
      login: { username: "passkey-only", passkey: null, hasPassword: false },
    });

    it("shows that it is the password that gets filled", async () => {
      await initList({ ciphers: [work, personal], fillsPassword: true });

      const rows = getRows();
      expect(getRowText(rows[0], "cipher-name")).toBe("jeremy@work.example");
      expect(getRowText(rows[0], "cipher-password")).toBe("•".repeat(8));
      expect(getRowText(rows[1], "cipher-password")).toBe("•".repeat(8));
    });

    it("stands in for every password with the same number of dots", async () => {
      await initList({ ciphers: [work, personal, admin], fillsPassword: true });

      const dots = getRows().map((row) => getRowText(row, "cipher-password"));
      expect(new Set(dots).size).toBe(1);
    });

    it("keeps the dots from being read out", async () => {
      await initList({ ciphers: [work], fillsPassword: true });

      expect(getRows()[0].querySelector(".cipher-password").getAttribute("aria-hidden")).toBe(
        "true",
      );
    });

    it("leaves the dots out on a field that takes the username", async () => {
      await initList({ ciphers: [work, personal] });

      expect(getContainer().querySelector(".cipher-password")).toBeNull();
    });

    it("leaves the dots out for a login that has no password to fill", async () => {
      await initList({ ciphers: [work, withoutPassword], fillsPassword: true });

      const rows = getRows();
      expect(getRowText(rows[0], "cipher-password")).not.toBeNull();
      expect(getRowText(rows[1], "cipher-password")).toBeNull();
    });

    it("shows the dots ahead of the name of the vault item", async () => {
      await initList({ ciphers: [work, admin], fillsPassword: true });

      const details = getRows()[0].querySelector(".cipher-details");
      expect(Array.from(details.children).map((child) => child.className)).toEqual([
        "cipher-name",
        "cipher-password",
        "cipher-subtitle",
      ]);
    });

    it("takes the dots on and off as the focus moves between the fields of a form", async () => {
      await initList({ ciphers: [work, personal] });

      await postListMessage({
        command: "updateAutofillInlineMenuListFilter",
        filterQuery: "",
        fillsPassword: true,
      });
      expect(getContainer().querySelectorAll(".cipher-password")).toHaveLength(2);

      await postListMessage({
        command: "updateAutofillInlineMenuListFilter",
        filterQuery: "",
        fillsPassword: false,
      });
      expect(getContainer().querySelector(".cipher-password")).toBeNull();
    });
  });

  describe("keeping the list from sticking out past the focused field", () => {
    it("limits its width to what it is told the field allows for", async () => {
      await initList({ ciphers: [work], maxWidth: 236 });

      expect(getContainer().style.maxWidth).toBe("236px");
    });

    it("falls back to the limit of its stylesheet when it is not told", async () => {
      await initList({ ciphers: [work] });

      expect(getContainer().style.maxWidth).toBe("");
    });

    it("sizes itself from scratch when the focus moves to a field of another width", async () => {
      await initList({ ciphers: [work], maxWidth: 300 });
      jest
        .spyOn(getContainer(), "getBoundingClientRect")
        .mockReturnValue({ width: 290, height: 36 } as DOMRect);
      autofillInlineMenuList["handleResizeObserver"]([
        { target: getContainer() },
      ] as unknown as ResizeObserverEntry[]);
      expect(getContainer().style.minWidth).toBe("290px");
      jest
        .spyOn(getContainer(), "getBoundingClientRect")
        .mockReturnValue({ width: 220, height: 36 } as DOMRect);

      await postListMessage({
        command: "updateAutofillInlineMenuListFilter",
        filterQuery: "",
        maxWidth: 220,
      });

      expect(getContainer().style.maxWidth).toBe("220px");
      expectPostedToParent({
        command: "updateAutofillInlineMenuListHeight",
        styles: { height: "36px", width: "220px" },
      });
    });
  });

  describe("staying loaded between the times the inline menu is shown", () => {
    const expectReset = () => postListMessage({ command: "resetAutofillInlineMenuPage" });

    it("lets the page that holds it know once it is ready to show something", async () => {
      await initList({ ciphers: [work] });

      expectPostedToParent({ command: "autofillInlineMenuPageReady" });
    });

    it("lets go of everything it was showing when the inline menu closes", async () => {
      await initList({ ciphers: [work, personal], filterQuery: "jer", usernameHint: "x" });

      await expectReset();

      expect(getContainer().children.length).toBe(0);
      expect(autofillInlineMenuList["ciphers"]).toEqual([]);
      expect(autofillInlineMenuList["filterQuery"]).toBe("");
      expect(autofillInlineMenuList["usernameHint"]).toBe("");
      expect(getContainer().style.minWidth).toBe("");
    });

    it("ignores what it is sent for as long as the inline menu is closed", async () => {
      await initList({ ciphers: [work] });
      await expectReset();
      (globalThis.parent.postMessage as jest.Mock).mockClear();

      await postListMessage({
        command: "updateAutofillInlineMenuListCiphers",
        ciphers: [work, personal],
      });
      await postListMessage({ command: "updateAutofillInlineMenuListFilter", filterQuery: "j" });
      await postListMessage({ command: "autofillInlineMenuListKeyboardCommand", key: "ArrowDown" });

      expect(getContainer().children.length).toBe(0);
      expect(globalThis.parent.postMessage).not.toHaveBeenCalled();
    });

    it("shows what it is given the next time the inline menu opens, without building itself again", async () => {
      await initList({ ciphers: [work, personal] });
      const container = getContainer();
      const stylesheetLink = autofillInlineMenuList["shadowDom"].querySelector("link");
      await expectReset();

      postWindowMessage(createInitAutofillInlineMenuListMessageMock({ portKey, ciphers: [admin] }));
      await flushPromises();

      expect(getContainer()).toBe(container);
      expect(autofillInlineMenuList["shadowDom"].querySelector("link")).toBe(stylesheetLink);
      expect(autofillInlineMenuList["shadowDom"].querySelectorAll("link")).toHaveLength(1);
      expect(getRows()).toHaveLength(1);
      expect(getRowText(getRows()[0], "cipher-name")).toBe("root");
    });

    it("reports its size again when it opens with the same content as before", async () => {
      await initList({ ciphers: [work] });
      jest
        .spyOn(getContainer(), "getBoundingClientRect")
        .mockReturnValue({ width: 250, height: 36 } as DOMRect);
      autofillInlineMenuList["handleResizeObserver"]([
        { target: getContainer() },
      ] as unknown as ResizeObserverEntry[]);
      await expectReset();
      (globalThis.parent.postMessage as jest.Mock).mockClear();

      postWindowMessage(createInitAutofillInlineMenuListMessageMock({ portKey, ciphers: [work] }));
      await flushPromises();

      expectPostedToParent({
        command: "updateAutofillInlineMenuListHeight",
        styles: { height: "36px", width: "250px" },
      });
    });

    it("is free to be narrower than it was the time before", async () => {
      await initList({ ciphers: [work] });
      jest
        .spyOn(getContainer(), "getBoundingClientRect")
        .mockReturnValue({ width: 290, height: 36 } as DOMRect);
      autofillInlineMenuList["handleResizeObserver"]([
        { target: getContainer() },
      ] as unknown as ResizeObserverEntry[]);
      await expectReset();
      jest
        .spyOn(getContainer(), "getBoundingClientRect")
        .mockReturnValue({ width: 180, height: 36 } as DOMRect);

      postWindowMessage(createInitAutofillInlineMenuListMessageMock({ portKey, ciphers: [admin] }));
      await flushPromises();

      expectPostedToParent({
        command: "updateAutofillInlineMenuListHeight",
        styles: { height: "36px", width: "180px" },
      });
    });

    it("takes on the theme that it is opened with each time", async () => {
      await initList({ ciphers: [work], theme: ThemeTypes.Light });
      await expectReset();

      postWindowMessage(
        createInitAutofillInlineMenuListMessageMock({ portKey, theme: ThemeTypes.Dark }),
      );
      await flushPromises();

      expect(getContainer().classList.contains("theme_dark")).toBe(true);
      expect(getContainer().classList.contains("theme_light")).toBe(false);
      expect(document.documentElement.classList.contains("theme_light")).toBe(false);
    });

    it("presents the view that fits each time it opens", async () => {
      await initList({ authStatus: AuthenticationStatus.Locked });
      expect(getContainer().querySelector("#unlock-button")).not.toBeNull();
      await expectReset();

      postWindowMessage(createInitAutofillInlineMenuListMessageMock({ portKey, ciphers: [work] }));
      await flushPromises();

      expect(getContainer().querySelector("#unlock-button")).toBeNull();
      expect(getRows()).toHaveLength(1);
    });

    it("has no selection left over from the time before", async () => {
      await initList({ ciphers: [work, personal] });
      await postListMessage({ command: "autofillInlineMenuListKeyboardCommand", key: "ArrowDown" });
      await expectReset();

      postWindowMessage(
        createInitAutofillInlineMenuListMessageMock({ portKey, ciphers: [work, personal] }),
      );
      await flushPromises();

      expect(getContainer().querySelector(".active")).toBeNull();
      expectPostedToParent({
        command: "updateAutofillInlineMenuListState",
        listState: { itemCount: 2, hasSelection: false },
      });
    });
  });
});
