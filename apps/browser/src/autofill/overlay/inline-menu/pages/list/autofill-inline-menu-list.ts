import "@webcomponents/custom-elements";

import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { EVENTS } from "@bitwarden/common/autofill/constants";
// Imported from their own files rather than through the barrels, which would pull a
// good part of the platform into a page that has to load every time the list opens.
import { ThemeTypes } from "@bitwarden/common/platform/enums/theme-type.enum";
import { CipherType } from "@bitwarden/common/vault/enums/cipher-type";

import {
  InlineMenuCipherData,
  InlineMenuKeyboardCommand,
} from "../../../../background/abstractions/overlay.background";
import { InlineMenuFillType } from "../../../../enums/autofill-overlay.enum";
import { buildSvgDomElement, specialCharacterToKeyMap } from "../../../../utils";
import { EventSecurity } from "../../../../utils/event-security";
import {
  filterInlineMenuCiphers,
  getInlineMenuCipherLabels,
  getInlineMenuMatchRanges,
  narrowInlineMenuCiphersToUsername,
} from "../../../../utils/inline-menu-filter";
import { resolveTheme } from "../../../../utils/resolve-theme";
import {
  creditCardIcon,
  globeIcon,
  idCardIcon,
  keyIcon,
  lockIcon,
  passkeyIcon,
  plusIcon,
  refreshIcon,
  spinnerIcon,
  viewCipherIcon,
} from "../../../../utils/svg-icons";
import {
  AutofillInlineMenuListKeyboardCommandMessage,
  AutofillInlineMenuListWindowMessageHandlers,
  InitAutofillInlineMenuListMessage,
  UpdateAutofillInlineMenuGeneratedPasswordMessage,
  UpdateAutofillInlineMenuListCiphersParams,
  UpdateAutofillInlineMenuListFilterMessage,
} from "../../abstractions/autofill-inline-menu-list";
import { AutofillInlineMenuPageElement } from "../shared/autofill-inline-menu-page-element";

type InlineMenuListView =
  "ciphers" | "locked" | "saveLogin" | "passwordGenerator" | "authenticating";

/**
 * Something within the list that can be picked, either with the pointer or the keyboard.
 */
type InlineMenuListItem = {
  /** The element that is marked as active while the item is selected. */
  element: HTMLElement;
  /** The button that takes the focus when the list itself is focused. */
  button: HTMLButtonElement;
  activate: () => void;
};

/** How long to wait on the stylesheet before rendering regardless, in milliseconds. */
const styleSheetLoadTimeout = 250;
/**
 * The number of dots that stand in for a password. It is the same for every login, so
 * that it says nothing about the password itself.
 */
const maskedPasswordLength = 8;
/** The number of seconds left on a verification code at which it is flagged as expiring. */
const totpExpiryWarningSeconds = 7;

export class AutofillInlineMenuList extends AutofillInlineMenuPageElement {
  /** Non-null asserted. Set in initAutofillInlineMenuList before any read. */
  private inlineMenuListContainer!: HTMLDivElement;
  private resizeObserver: ResizeObserver;
  private ciphers: InlineMenuCipherData[] = [];
  private filterQuery = "";
  private openedExplicitly = false;
  private usernameHint = "";
  /** Identifies whether the focused field is one that takes the password of a login. */
  private fillsPassword = false;
  /** Counts the times the inline menu was opened or closed, to tell stale work apart. */
  private sessionId = 0;
  private styleSheetLoaded: Promise<void> | null = null;
  /** Non-null asserted. Set in initAutofillInlineMenuList from message. */
  private inlineMenuFillType!: InlineMenuFillType;
  private showInlineMenuAccountCreation = false;
  private showPasskeysLabels = false;
  private view: InlineMenuListView = "ciphers";
  private items: InlineMenuListItem[] = [];
  private activeItemIndex = -1;
  private reportedItemCount = 0;
  private reportedHasSelection = false;
  private widestReportedWidth = 0;
  private lastReportedSize = "";
  /** Describes the cipher list as it was last rendered, to tell when rendering can be skipped. */
  private renderedCipherListSignature: string | null = null;
  private totpCountdownInterval: number | ReturnType<typeof setInterval> | null = null;
  private isPasskeyAuthInProgress = false;
  private authStatus: AuthenticationStatus = AuthenticationStatus.Locked;
  private isInitialized = false;
  private readonly inlineMenuListWindowMessageHandlers: AutofillInlineMenuListWindowMessageHandlers =
    {
      initAutofillInlineMenuList: ({ message }) => this.initAutofillInlineMenuList(message),
      checkAutofillInlineMenuListFocused: () => this.checkInlineMenuListFocused(),
      updateAutofillInlineMenuListCiphers: ({ message }) => this.updateListItems(message),
      updateAutofillInlineMenuListFilter: ({ message }) => this.updateListFilter(message),
      resetAutofillInlineMenuPage: () => this.resetInlineMenuListPage(),
      updateAutofillInlineMenuGeneratedPassword: ({ message }) =>
        this.handleUpdateAutofillInlineMenuGeneratedPassword(message),
      showSaveLoginInlineMenuList: () => this.handleShowSaveLoginInlineMenuList(),
      focusAutofillInlineMenuList: () => this.focusInlineMenuList(),
      autofillInlineMenuListKeyboardCommand: ({ message }) => this.handleKeyboardCommand(message),
    };

  constructor() {
    super();

    this.resizeObserver = new ResizeObserver(this.handleResizeObserver);
    this.setupInlineMenuListGlobalListeners();
  }

  /**
   * Initializes the inline menu list and renders the view that fits the state it was
   * opened in. This happens each time the inline menu opens: the page itself stays loaded
   * in between, so only the first time has anything to build or wait on.
   *
   * Nothing is rendered before the stylesheet has loaded, since the size of the rendered
   * content is what the list is sized to on the page.
   *
   * @param message - The message containing the data to initialize the inline menu list.
   */
  private async initAutofillInlineMenuList(message: InitAutofillInlineMenuListMessage) {
    const {
      translations,
      styleSheetUrl,
      theme,
      authStatus,
      ciphers = [],
      portKey,
      inlineMenuFillType = CipherType.Login,
      showInlineMenuAccountCreation = false,
      showPasskeysLabels = false,
      generatedPassword,
      showSaveLoginMenu,
      filterQuery,
      openedExplicitly = false,
      usernameHint,
      fillsPassword = false,
      maxWidth,
    } = message;
    const sessionId = ++this.sessionId;
    this.isInitialized = false;
    this.isPasskeyAuthInProgress = false;

    if (!this.inlineMenuListContainer) {
      this.buildInlineMenuListPage(
        await this.initAutofillInlineMenuPage("list", styleSheetUrl, translations, portKey),
      );
    } else {
      this.setInlineMenuPageSession("list", translations, portKey);
    }

    await this.styleSheetLoaded;
    if (sessionId !== this.sessionId) {
      // The inline menu was closed or opened again while the stylesheet was loading.
      return;
    }

    this.authStatus = authStatus;
    this.inlineMenuFillType = inlineMenuFillType;
    this.showPasskeysLabels = showPasskeysLabels;
    this.showInlineMenuAccountCreation = showInlineMenuAccountCreation;
    this.ciphers = ciphers || [];
    this.filterQuery = filterQuery || "";
    this.openedExplicitly = openedExplicitly;
    this.usernameHint = usernameHint || "";
    this.fillsPassword = fillsPassword;

    this.applyTheme(theme);
    this.resetInlineMenuContainer("ciphers");
    this.resetReportedSize();
    this.applyMaxWidth(maxWidth);
    this.isInitialized = true;
    // Tells the page that holds the list that it is alive and about to show something.
    this.postMessageToParent({ command: "autofillInlineMenuPageReady" });

    if (authStatus !== AuthenticationStatus.Unlocked) {
      this.buildLockedInlineMenu();
      return;
    }

    if (showSaveLoginMenu) {
      this.buildSaveLoginInlineMenu();
      return;
    }

    if (generatedPassword) {
      this.buildPasswordGenerator(generatedPassword);
      return;
    }

    this.renderCipherList();
  }

  /**
   * Builds the parts of the page that stay in place for as long as it is loaded.
   *
   * @param linkElement - The link element that loads the stylesheet.
   */
  private buildInlineMenuListPage(linkElement: HTMLLinkElement) {
    this.inlineMenuListContainer = globalThis.document.createElement("div");
    this.inlineMenuListContainer.classList.add("inline-menu-list-container");
    this.inlineMenuListContainer.addEventListener(EVENTS.KEYDOWN, this.handleContainerKeyDown);
    // Picking something with the pointer should not take the focus away from the field.
    this.inlineMenuListContainer.addEventListener("mousedown", this.handleContainerMouseDown);

    this.styleSheetLoaded = this.waitForStyleSheet(linkElement);
    this.shadowDom.append(linkElement, this.inlineMenuListContainer);
    this.resizeObserver.observe(this.inlineMenuListContainer);
  }

  /**
   * Applies the theme that the list is presented in.
   *
   * @param theme - The theme chosen by the user.
   */
  private applyTheme(theme: string) {
    const lightThemeClass = `theme_${ThemeTypes.Light}`;
    const darkThemeClass = `theme_${ThemeTypes.Dark}`;
    const themeClass = resolveTheme(theme) === ThemeTypes.Dark ? darkThemeClass : lightThemeClass;
    for (const element of [globalThis.document.documentElement, this.inlineMenuListContainer]) {
      element.classList.remove(lightThemeClass, darkThemeClass);
      element.classList.add(themeClass);
    }
  }

  /**
   * Lets go of everything that the list was showing. This is what happens when the inline
   * menu closes: the page stays loaded for the next time, but holds on to nothing.
   */
  private resetInlineMenuListPage() {
    this.sessionId++;
    this.isInitialized = false;
    this.isPasskeyAuthInProgress = false;
    this.ciphers = [];
    this.filterQuery = "";
    this.openedExplicitly = false;
    this.usernameHint = "";
    this.fillsPassword = false;
    this.reportedItemCount = 0;
    this.reportedHasSelection = false;
    globalThis.document.removeEventListener(EVENTS.MOUSEOUT, this.handleMouseOutEvent);

    if (this.inlineMenuListContainer) {
      this.resetInlineMenuContainer("ciphers");
      this.resetReportedSize();
      this.inlineMenuListContainer.removeAttribute("role");
      this.inlineMenuListContainer.removeAttribute("aria-modal");
    }
  }

  /**
   * Forgets the size that was reported for the list, so that the next one is reported
   * whatever it is, and the list is free to become narrower than it was before.
   */
  private resetReportedSize() {
    this.widestReportedWidth = 0;
    this.lastReportedSize = "";
    this.inlineMenuListContainer.style.minWidth = "";
  }

  /**
   * Resolves once the stylesheet of the list has been applied.
   *
   * @param linkElement - The link element that loads the stylesheet.
   */
  private waitForStyleSheet(linkElement: HTMLLinkElement): Promise<void> {
    return new Promise((resolve) => {
      const timeout = globalThis.setTimeout(resolve, styleSheetLoadTimeout);
      const handleSettled = () => {
        globalThis.clearTimeout(timeout);
        resolve();
      };

      linkElement.addEventListener(EVENTS.LOAD, handleSettled, { once: true });
      linkElement.addEventListener("error", handleSettled, { once: true });
    });
  }

  /**
   * Clears the list ahead of rendering a view into it.
   *
   * @param view - The view that is about to be rendered.
   */
  private resetInlineMenuContainer(view: InlineMenuListView) {
    this.view = view;
    this.items = [];
    this.activeItemIndex = -1;
    this.renderedCipherListSignature = null;
    this.clearTotpCountdown();
    this.inlineMenuListContainer?.replaceChildren();
  }

  /**
   * Builds a button that takes up a full row of the list.
   *
   * @param text - The text shown on the button.
   * @param ariaLabel - The label that describes the button to assistive technology.
   * @param icon - The svg markup of the icon shown ahead of the text.
   * @param onActivate - The action taken when the button is picked.
   */
  private buildActionItem(text: string, ariaLabel: string, icon: string, onActivate: () => void) {
    const button = globalThis.document.createElement("button");
    button.tabIndex = -1;
    button.type = "button";
    button.classList.add("inline-menu-list-action", "action-button");
    button.setAttribute("aria-label", ariaLabel);

    const iconElement = globalThis.document.createElement("span");
    iconElement.classList.add("item-icon");
    iconElement.setAttribute("aria-hidden", "true");
    iconElement.append(buildSvgDomElement(icon));

    const textElement = globalThis.document.createElement("span");
    textElement.classList.add("action-text");
    textElement.textContent = text;

    button.append(iconElement, textElement);
    button.addEventListener(EVENTS.CLICK, (event: MouseEvent) => {
      /**
       * Reject synthetic events (not originating from the user agent)
       */
      if (!EventSecurity.isEventTrusted(event)) {
        return;
      }

      onActivate();
    });

    const row = globalThis.document.createElement("div");
    row.classList.add("inline-menu-list-row");
    row.append(button);
    this.items.push({ element: row, button, activate: onActivate });

    return row;
  }

  /**
   * Builds the locked inline menu, which is displayed when the user is not authenticated.
   * Facilitates the ability to unlock the extension from the inline menu.
   */
  private buildLockedInlineMenu() {
    this.resetInlineMenuContainer("locked");

    const unlockItem = this.buildActionItem(
      this.getTranslation("unlockAccount"),
      this.getTranslation("unlockAccountAria"),
      lockIcon,
      () => this.postMessageToParent({ command: "unlockVault" }),
    );
    unlockItem.setAttribute(
      "title",
      this.getTranslation("unlockYourAccountToViewAutofillSuggestions"),
    );
    unlockItem.querySelector("button")?.setAttribute("id", "unlock-button");

    this.inlineMenuListContainer.append(unlockItem);
    this.reportListState();
  }

  /**
   * Builds the inline menu list as a prompt that asks the user if they'd like to save the login data.
   */
  private buildSaveLoginInlineMenu() {
    this.resetInlineMenuContainer("saveLogin");
    this.showInlineMenuAccountCreation = true;

    const saveLoginItem = this.buildActionItem(
      this.getTranslation("saveToBitwarden"),
      `${this.getTranslation("saveToBitwarden")}, ${this.getTranslation("opensInANewWindow")}`,
      plusIcon,
      this.addNewVaultItem,
    );
    saveLoginItem.querySelector("button")?.classList.add("save-login");

    this.inlineMenuListContainer.append(saveLoginItem);
    this.reportListState();
  }

  /**
   * Handles the show save login inline menu list message that is triggered from the background script.
   */
  private handleShowSaveLoginInlineMenuList() {
    if (this.isInitialized && this.authStatus === AuthenticationStatus.Unlocked) {
      this.buildSaveLoginInlineMenu();
    }
  }

  /**
   * Builds the password generator within the inline menu.
   *
   * @param generatedPassword - The generated password to display.
   */
  private buildPasswordGenerator(generatedPassword: string) {
    this.resetInlineMenuContainer("passwordGenerator");

    const fillGeneratedPassword = () =>
      this.postMessageToParent({ command: "fillGeneratedPassword" });
    const refreshGeneratedPassword = () =>
      this.postMessageToParent({ command: "refreshGeneratedPassword" });

    const fillButton = globalThis.document.createElement("button");
    fillButton.tabIndex = -1;
    fillButton.type = "button";
    fillButton.classList.add("inline-menu-list-action", "fill-generated-password-button");
    fillButton.setAttribute("aria-label", this.getTranslation("fillGeneratedPassword"));

    const iconElement = globalThis.document.createElement("span");
    iconElement.classList.add("item-icon");
    iconElement.setAttribute("aria-hidden", "true");
    iconElement.append(buildSvgDomElement(keyIcon));

    const heading = globalThis.document.createElement("span");
    heading.classList.add("password-generator-heading");
    heading.textContent = this.getTranslation("fillGeneratedPassword");

    const content = globalThis.document.createElement("span");
    content.id = "password-generator-content";
    content.classList.add("password-generator-content");
    content.append(heading, this.buildColorizedPasswordElement(generatedPassword));

    fillButton.append(iconElement, content);
    fillButton.addEventListener(EVENTS.CLICK, (event: MouseEvent) => {
      /**
       * Reject synthetic events (not originating from the user agent)
       */
      if (EventSecurity.isEventTrusted(event)) {
        fillGeneratedPassword();
      }
    });

    const refreshButton = globalThis.document.createElement("button");
    refreshButton.tabIndex = -1;
    refreshButton.type = "button";
    refreshButton.classList.add("inline-menu-list-action", "refresh-generated-password-button");
    refreshButton.setAttribute("aria-label", this.getTranslation("regeneratePassword"));
    refreshButton.setAttribute("title", this.getTranslation("regeneratePassword"));
    refreshButton.append(buildSvgDomElement(refreshIcon));
    refreshButton.addEventListener(EVENTS.CLICK, (event: MouseEvent) => {
      /**
       * Reject synthetic events (not originating from the user agent)
       */
      if (EventSecurity.isEventTrusted(event)) {
        refreshGeneratedPassword();
      }
    });

    const row = globalThis.document.createElement("div");
    row.classList.add("inline-menu-list-row", "password-generator-row");
    row.append(fillButton, refreshButton);

    this.items.push(
      { element: fillButton, button: fillButton, activate: fillGeneratedPassword },
      { element: refreshButton, button: refreshButton, activate: refreshGeneratedPassword },
    );

    this.inlineMenuListContainer.append(row);
    this.reportListState();
  }

  /**
   * Builds the colorized password content element.
   *
   * @param password - The password to display.
   */
  private buildColorizedPasswordElement(password: string) {
    let ariaDescription = `${this.getTranslation("generatedPassword")}: `;
    const passwordContainer = globalThis.document.createElement("span");
    passwordContainer.classList.add("colorized-password");
    const appendPasswordCharacter = (character: string, type: string) => {
      const characterElement = globalThis.document.createElement("span");
      characterElement.classList.add(`password-${type}`);
      characterElement.textContent = character;

      passwordContainer.appendChild(characterElement);
    };

    const passwordArray = Array.from(password);
    for (let i = 0; i < passwordArray.length; i++) {
      const character = passwordArray[i];

      if (character.match(/\W/)) {
        appendPasswordCharacter(character, "special");
        ariaDescription += `${this.getTranslation(specialCharacterToKeyMap[character])} `;
        continue;
      }

      if (character.match(/\d/)) {
        appendPasswordCharacter(character, "number");
        ariaDescription += `${character} `;
        continue;
      }

      appendPasswordCharacter(character, "letter");
      ariaDescription +=
        character === character.toLowerCase()
          ? `${this.getTranslation("lowercaseAriaLabel")} ${character} `
          : `${this.getTranslation("uppercaseAriaLabel")} ${character} `;
    }

    passwordContainer.setAttribute("aria-label", ariaDescription);
    return passwordContainer;
  }

  /**
   * Updates the generated password content element with the passed generated password.
   *
   * @param message - The message containing the generated password.
   */
  private handleUpdateAutofillInlineMenuGeneratedPassword(
    message: UpdateAutofillInlineMenuGeneratedPasswordMessage,
  ) {
    if (
      !this.isInitialized ||
      this.authStatus !== AuthenticationStatus.Unlocked ||
      !message.generatedPassword
    ) {
      return;
    }

    const colorizedPasswordElement =
      this.view === "passwordGenerator"
        ? this.inlineMenuListContainer.querySelector(".colorized-password")
        : null;
    if (!colorizedPasswordElement) {
      this.buildPasswordGenerator(message.generatedPassword);
      return;
    }

    colorizedPasswordElement.replaceWith(
      this.buildColorizedPasswordElement(message.generatedPassword),
    );
  }

  /**
   * Updates the list items with the passed ciphers.
   *
   * @param ciphers - The ciphers to display in the inline menu list.
   * @param showInlineMenuAccountCreation - Whether identity ciphers are shown on login fields.
   */
  private updateListItems({
    ciphers = [],
    showInlineMenuAccountCreation = false,
    showPasskeysLabels,
  }: UpdateAutofillInlineMenuListCiphersParams) {
    if (!this.isInitialized || this.isPasskeyAuthInProgress) {
      return;
    }

    this.ciphers = ciphers || [];
    this.showInlineMenuAccountCreation = showInlineMenuAccountCreation;
    if (typeof showPasskeysLabels === "boolean") {
      this.showPasskeysLabels = showPasskeysLabels;
    }

    this.renderCipherList();
  }

  /**
   * Narrows the list down to the ciphers that match what was typed into the focused field.
   *
   * @param message - The message containing the text typed into the focused field.
   */
  private updateListFilter({
    filterQuery,
    openedExplicitly = false,
    usernameHint,
    fillsPassword = false,
    maxWidth,
  }: UpdateAutofillInlineMenuListFilterMessage) {
    if (!this.isInitialized) {
      return;
    }

    this.filterQuery = filterQuery || "";
    this.openedExplicitly = openedExplicitly;
    this.usernameHint = usernameHint || "";
    this.fillsPassword = fillsPassword;
    this.applyMaxWidth(maxWidth);

    if (this.view === "ciphers" && !this.isPasskeyAuthInProgress) {
      this.renderCipherList();
    }
    this.reportListSize();
  }

  /**
   * Limits how much room the list may take up sideways, which follows the width of the
   * focused field. A list that is given a different limit sizes itself from scratch.
   *
   * @param maxWidth - The most room that the list may take up, in pixels.
   */
  private applyMaxWidth(maxWidth?: number) {
    const maxWidthStyle =
      typeof maxWidth === "number" && maxWidth > 0 ? `${Math.round(maxWidth)}px` : "";
    if (this.inlineMenuListContainer.style.maxWidth === maxWidthStyle) {
      return;
    }

    this.resetReportedSize();
    this.inlineMenuListContainer.style.maxWidth = maxWidthStyle;
  }

  /**
   * Filters the ciphers to include only TOTP-related ones if the field is a TOTP field.
   * If the field is a TOTP field but no TOTP is present, it returns an empty array.
   *
   * @param ciphers - The list of ciphers to filter.
   * @returns The filtered list of ciphers or an empty list if no valid TOTP ciphers are present.
   */
  private getFilteredCiphersForTotpField(ciphers: InlineMenuCipherData[]): InlineMenuCipherData[] {
    if (!ciphers?.length) {
      return [];
    }

    const isTotpField =
      this.inlineMenuFillType === CipherType.Login &&
      ciphers.some((cipher) => cipher.login?.totpField);

    if (isTotpField) {
      return ciphers.filter((cipher) => cipher.login?.totp);
    }

    return ciphers;
  }

  /**
   * Renders the ciphers that can fill the focused field, narrowed down to what was typed
   * into it. When nothing is left to offer the list is left empty, which keeps it out of
   * sight. The exception is the user having asked for the list directly, in which case
   * they are told that there is nothing to show and can add a new item.
   */
  private renderCipherList() {
    // A form that already holds the username only gets offered the logins of that account.
    // Asking for the list directly lifts this, which is the way to get at the other logins.
    const availableCiphers = narrowInlineMenuCiphersToUsername(
      this.getFilteredCiphersForTotpField(this.ciphers),
      this.openedExplicitly ? null : this.usernameHint,
    );
    let ciphers = filterInlineMenuCiphers(availableCiphers, this.filterQuery);
    if (this.showPasskeysLabels) {
      // Keeps the passkeys together under their heading after the ciphers were ranked.
      ciphers = [
        ...ciphers.filter((cipher) => cipher.login?.passkey),
        ...ciphers.filter((cipher) => !cipher.login?.passkey),
      ];
    }

    // The background script sends the ciphers again whenever the vault or the tab changes,
    // which is most often a repeat of what is already shown. Rendering that again would
    // swap out the rows under the pointer and swallow a click that was in progress.
    const showNames = this.shouldShowCipherNames(availableCiphers);
    const signature = JSON.stringify([
      ciphers,
      this.filterQuery,
      this.openedExplicitly,
      this.showInlineMenuAccountCreation,
      this.showPasskeysLabels,
      showNames,
      this.fillsPassword,
    ]);
    if (this.view === "ciphers" && this.renderedCipherListSignature === signature) {
      return;
    }

    this.resetInlineMenuContainer("ciphers");
    this.renderedCipherListSignature = signature;

    if (!ciphers.length) {
      if (this.openedExplicitly && !this.filterQuery.trim()) {
        this.buildNoResultsInlineMenuList();
      }

      this.reportListState();
      return;
    }

    const ciphersList = globalThis.document.createElement("ul");
    ciphersList.classList.add("inline-menu-list-actions");
    ciphersList.setAttribute("role", "list");

    let passkeysHeadingAdded = false;
    let passwordsHeadingAdded = false;
    for (const cipher of ciphers) {
      if (this.showPasskeysLabels && cipher.login?.passkey && !passkeysHeadingAdded) {
        ciphersList.append(this.buildListHeading(this.getTranslation("passkeys")));
        passkeysHeadingAdded = true;
      }

      if (passkeysHeadingAdded && !cipher.login?.passkey && !passwordsHeadingAdded) {
        ciphersList.append(this.buildListHeading(this.getTranslation("passwords")));
        passwordsHeadingAdded = true;
      }

      ciphersList.append(this.buildCipherListItem(cipher, showNames));
    }

    this.inlineMenuListContainer.append(ciphersList);
    // The list is capped at a few rows and scrolls beyond that. Its scrollbar is then given
    // room of its own, so that it does not cut into the text of the rows.
    ciphersList.classList.toggle(
      "inline-menu-list-actions--scrollable",
      ciphersList.scrollHeight > ciphersList.clientHeight,
    );

    if (this.showInlineMenuAccountCreation && this.openedExplicitly) {
      this.inlineMenuListContainer.append(this.buildNewItemButton());
    }

    this.startTotpCountdown();
    this.reportListState();
  }

  /**
   * The name of the vault item only says something when it tells the listed logins apart.
   * Logins saved for one site commonly share their name, in which case the name is left
   * out and each row is identified by its username alone.
   *
   * @param ciphers - The ciphers that can fill the focused field.
   */
  private shouldShowCipherNames(ciphers: InlineMenuCipherData[]) {
    const names = new Set(ciphers.filter((cipher) => cipher.login).map((cipher) => cipher.name));
    return names.size > 1;
  }

  /**
   * Builds a heading that separates the passkeys from the passwords.
   *
   * @param text - The text of the heading.
   */
  private buildListHeading(text: string) {
    const heading = globalThis.document.createElement("li");
    heading.classList.add("inline-menu-list-heading");
    heading.textContent = text;

    return heading;
  }

  /**
   * Inline menu view that is presented when no ciphers are found for a given page.
   * Facilitates the ability to add a new vault item from the inline menu.
   */
  private buildNoResultsInlineMenuList() {
    const noItemsMessage = globalThis.document.createElement("div");
    noItemsMessage.classList.add("no-items", "inline-menu-list-message");
    noItemsMessage.textContent = this.getTranslation("noItemsToShow");

    this.inlineMenuListContainer.append(noItemsMessage, this.buildNewItemButton());
  }

  /**
   * Builds the "New Item" button.
   */
  private buildNewItemButton() {
    const newItemButton = this.buildActionItem(
      this.getNewItemButtonText(),
      this.getNewItemAriaLabel(),
      plusIcon,
      this.addNewVaultItem,
    );
    newItemButton.classList.add("new-item-row");
    newItemButton.querySelector("button")?.setAttribute("id", "new-item-button");

    return newItemButton;
  }

  /**
   * Gets the new item text for the button based on the cipher type the focused field is filled by.
   */
  private getNewItemButtonText() {
    if (this.isFilledByLoginCipher() || this.showInlineMenuAccountCreation) {
      return this.getTranslation("newLogin");
    }

    if (this.isFilledByCardCipher()) {
      return this.getTranslation("newCard");
    }

    if (this.isFilledByIdentityCipher()) {
      return this.getTranslation("newIdentity");
    }

    return this.getTranslation("newItem");
  }

  /**
   * Gets the aria label for the new item button based on the cipher type the focused field is filled by.
   */
  private getNewItemAriaLabel() {
    if (this.isFilledByLoginCipher() || this.showInlineMenuAccountCreation) {
      return this.getTranslation("addNewLoginItemAria");
    }

    if (this.isFilledByCardCipher()) {
      return this.getTranslation("addNewCardItemAria");
    }

    if (this.isFilledByIdentityCipher()) {
      return this.getTranslation("addNewIdentityItemAria");
    }

    return this.getTranslation("addNewVaultItem");
  }

  /**
   * Sends a message to the parent window to add a new vault item.
   */
  private addNewVaultItem = () => {
    let addNewCipherType = this.inlineMenuFillType;

    if (this.showInlineMenuAccountCreation) {
      addNewCipherType = CipherType.Login;
    }

    this.postMessageToParent({
      command: "addNewVaultItem",
      addNewCipherType,
    });
  };

  /**
   * Builds the list item for a given cipher. The row is a single line that leads with
   * what identifies the account, which keeps the list from covering more of the page
   * than it has to.
   *
   * @param cipher - The cipher to build the list item for.
   * @param showName - Identifies whether the name of the vault item is shown for logins.
   */
  private buildCipherListItem(cipher: InlineMenuCipherData, showName: boolean) {
    const usePasskey = !!cipher.login?.passkey;
    const fillCipher = () => this.triggerFillCipher(cipher, usePasskey);

    const fillCipherElement = globalThis.document.createElement("button");
    fillCipherElement.tabIndex = -1;
    fillCipherElement.type = "button";
    fillCipherElement.classList.add("fill-cipher-button", "inline-menu-list-action");
    fillCipherElement.setAttribute(
      "aria-label",
      `${
        usePasskey
          ? this.getTranslation("logInWithPasskeyAriaLabel")
          : this.getTranslation("fillCredentialsFor")
      } ${cipher.name}`,
    );
    this.addFillCipherElementAriaDescription(fillCipherElement, cipher);
    fillCipherElement.append(
      this.buildCipherIconElement(cipher),
      this.buildCipherDetailsElement(cipher, showName),
    );
    if (usePasskey) {
      const passkeyBadge = globalThis.document.createElement("span");
      passkeyBadge.classList.add("cipher-badge");
      passkeyBadge.setAttribute("aria-hidden", "true");
      passkeyBadge.append(buildSvgDomElement(passkeyIcon));
      fillCipherElement.append(passkeyBadge);
    }
    if (this.isTotpCipher(cipher)) {
      fillCipherElement.append(this.buildTotpCountdownElement(cipher));
    }
    fillCipherElement.addEventListener(EVENTS.CLICK, (event: MouseEvent) => {
      /**
       * Reject synthetic events (not originating from the user agent)
       */
      if (EventSecurity.isEventTrusted(event)) {
        fillCipher();
      }
    });

    const viewCipherElement = globalThis.document.createElement("button");
    viewCipherElement.tabIndex = -1;
    viewCipherElement.type = "button";
    viewCipherElement.classList.add("view-cipher-button");
    viewCipherElement.setAttribute(
      "aria-label",
      `${this.getTranslation("view")} ${cipher.name}, ${this.getTranslation("opensInANewWindow")}`,
    );
    viewCipherElement.setAttribute("title", this.getTranslation("view"));
    viewCipherElement.append(buildSvgDomElement(viewCipherIcon));
    viewCipherElement.addEventListener(EVENTS.CLICK, (event: MouseEvent) => {
      /**
       * Reject synthetic events (not originating from the user agent)
       */
      if (EventSecurity.isEventTrusted(event)) {
        this.postMessageToParent({ command: "viewSelectedCipher", inlineMenuCipherId: cipher.id });
      }
    });

    const listItem = globalThis.document.createElement("li");
    listItem.setAttribute("role", "listitem");
    listItem.classList.add("inline-menu-list-actions-item", "inline-menu-list-row");
    listItem.append(fillCipherElement, viewCipherElement);

    this.items.push({ element: listItem, button: fillCipherElement, activate: fillCipher });

    return listItem;
  }

  /**
   * Adds an aria description to the fill cipher button for a given cipher.
   *
   * @param fillCipherElement - The fill cipher button element.
   * @param cipher - The cipher to add the aria description for.
   */
  private addFillCipherElementAriaDescription(
    fillCipherElement: HTMLButtonElement,
    cipher: InlineMenuCipherData,
  ) {
    if (cipher.login) {
      const passkeyUserName = cipher.login.passkey?.userName || "";
      const username = cipher.login.username || passkeyUserName;
      if (username) {
        fillCipherElement.setAttribute(
          "aria-description",
          `${this.getTranslation("username")?.toLowerCase()}: ${username}`,
        );
      }
      return;
    }

    if (cipher.card) {
      const cardParts = cipher.card.split(", *");
      if (cardParts.length === 1) {
        const cardDigits = cardParts[0].startsWith("*") ? cardParts[0].substring(1) : cardParts[0];
        fillCipherElement.setAttribute(
          "aria-description",
          `${this.getTranslation("cardNumberEndsWith")} ${cardDigits}`,
        );
        return;
      }

      const cardBrand = cardParts[0];
      const cardDigits = cardParts[1];
      fillCipherElement.setAttribute(
        "aria-description",
        `${cardBrand}, ${this.getTranslation("cardNumberEndsWith")} ${cardDigits}`,
      );
    }
  }

  /**
   * Triggers a fill of the passed cipher.
   *
   * @param cipher - The cipher to fill.
   * @param usePasskey - Whether the cipher uses a passkey.
   */
  private triggerFillCipher(cipher: InlineMenuCipherData, usePasskey: boolean) {
    if (usePasskey) {
      this.createPasskeyAuthenticatingLoader();
    }

    this.postMessageToParent({
      command: "fillAutofillInlineMenuCipher",
      inlineMenuCipherId: cipher.id,
      usePasskey,
    });
  }

  /**
   * Builds the icon for a given cipher. Prioritizes the favicon from a given cipher url
   * and the default icon element within the extension. If neither are available, the
   * globe icon is used.
   *
   * @param cipher - The cipher to build the icon for.
   */
  private buildCipherIconElement(cipher: InlineMenuCipherData) {
    const cipherIcon = globalThis.document.createElement("span");
    cipherIcon.classList.add("cipher-icon", "item-icon");
    cipherIcon.setAttribute("aria-hidden", "true");

    if (cipher.icon?.image) {
      try {
        const url = new URL(cipher.icon.image);
        const imageElement = globalThis.document.createElement("img");
        imageElement.alt = "";
        imageElement.decoding = "async";
        imageElement.addEventListener("error", () => {
          imageElement.replaceWith(buildSvgDomElement(globeIcon));
        });
        imageElement.src = url.href;
        cipherIcon.append(imageElement);

        return cipherIcon;
      } catch {
        // Silently default to the globe icon element if the image URL is invalid
      }
    }

    const iconClass = cipher.icon?.icon || "";
    if (iconClass.includes("bwi-credit-card")) {
      cipherIcon.append(buildSvgDomElement(creditCardIcon));
      return cipherIcon;
    }

    if (iconClass.includes("bwi-id-card")) {
      cipherIcon.append(buildSvgDomElement(idCardIcon));
      return cipherIcon;
    }

    if (iconClass.includes("bwi-key")) {
      cipherIcon.append(buildSvgDomElement(keyIcon));
      return cipherIcon;
    }

    cipherIcon.append(buildSvgDomElement(globeIcon));
    return cipherIcon;
  }

  /**
   * Identifies whether the row of a cipher presents its verification code.
   *
   * @param cipher - The cipher to check.
   */
  private isTotpCipher(cipher: InlineMenuCipherData) {
    return !!(cipher.login?.totpField && cipher.login?.totp);
  }

  /**
   * Builds the text shown for a given cipher, with the parts matching what was
   * typed into the focused field emphasized.
   *
   * @param cipher - The cipher to build the details for.
   * @param showName - Identifies whether the name of the vault item is shown for logins.
   */
  private buildCipherDetailsElement(cipher: InlineMenuCipherData, showName: boolean) {
    const cipherDetailsElement = globalThis.document.createElement("span");
    cipherDetailsElement.classList.add("cipher-details");

    const labels = getInlineMenuCipherLabels(cipher);

    if (this.isTotpCipher(cipher)) {
      const totpCode = cipher.login?.totp || "";
      const totpCodeElement = globalThis.document.createElement("span");
      totpCodeElement.classList.add("cipher-name", "totp-code");
      totpCodeElement.classList.toggle("masked-totp", !!cipher.reprompt);
      totpCodeElement.textContent = cipher.reprompt
        ? "●●●●●●"
        : `${totpCode.substring(0, 3)} ${totpCode.substring(3)}`;
      totpCodeElement.setAttribute("aria-label", this.getTranslation("totpCodeAria"));
      totpCodeElement.setAttribute("title", this.getTranslation("fillVerificationCode"));
      totpCodeElement.setAttribute("data-testid", "totp-code");
      cipherDetailsElement.append(totpCodeElement);

      const subtitleElement = this.buildCipherTextElement("cipher-subtitle", labels.primary);
      if (subtitleElement) {
        cipherDetailsElement.append(subtitleElement);
      }

      return cipherDetailsElement;
    }

    const primaryRanges = getInlineMenuMatchRanges(labels.primary, this.filterQuery);
    const secondaryRanges = getInlineMenuMatchRanges(labels.secondary, this.filterQuery);
    const primaryElement = this.buildCipherTextElement(
      "cipher-name",
      labels.primary,
      primaryRanges,
    );
    if (primaryElement) {
      cipherDetailsElement.append(primaryElement);
    }

    // On a field that takes the password, the row says that this is what it fills.
    if (this.fillsPassword && cipher.login && cipher.login.hasPassword !== false) {
      const passwordElement = globalThis.document.createElement("span");
      passwordElement.classList.add("cipher-password");
      passwordElement.setAttribute("aria-hidden", "true");
      passwordElement.textContent = "\u2022".repeat(maskedPasswordLength);
      cipherDetailsElement.append(passwordElement);
    }

    // A login that was only found through the name of its vault item shows that name,
    // so that it is clear why the login is being offered.
    const matchedOnSecondaryOnly = secondaryRanges.length > 0 && primaryRanges.length === 0;
    if (!cipher.login || showName || matchedOnSecondaryOnly) {
      const secondaryElement = this.buildCipherTextElement(
        "cipher-subtitle",
        labels.secondary,
        secondaryRanges,
      );
      if (secondaryElement) {
        cipherDetailsElement.append(secondaryElement);
      }
    }

    return cipherDetailsElement;
  }

  /**
   * Builds a piece of text shown for a cipher.
   *
   * @param className - The class name that identifies the role of the text.
   * @param text - The text to display.
   * @param matchRanges - The parts of the text that are emphasized.
   */
  private buildCipherTextElement(
    className: string,
    text: string,
    matchRanges: [number, number][] = [],
  ): HTMLSpanElement | null {
    if (!text) {
      return null;
    }

    const textElement = globalThis.document.createElement("span");
    textElement.classList.add(className);
    textElement.setAttribute("title", text);

    let textIndex = 0;
    for (const [start, end] of matchRanges) {
      if (start > textIndex) {
        textElement.append(text.substring(textIndex, start));
      }

      const matchElement = globalThis.document.createElement("mark");
      matchElement.textContent = text.substring(start, end);
      textElement.append(matchElement);
      textIndex = end;
    }

    if (textIndex < text.length) {
      textElement.append(text.substring(textIndex));
    }

    return textElement;
  }

  /**
   * Builds the element that counts down the seconds left on a verification code.
   *
   * @param cipher - The cipher that the verification code belongs to.
   */
  private buildTotpCountdownElement(cipher: InlineMenuCipherData) {
    const countdownElement = globalThis.document.createElement("span");
    countdownElement.classList.add("totp-countdown");
    countdownElement.setAttribute("aria-label", this.getTranslation("totpSecondsSpanAria"));
    countdownElement.dataset.totpInterval = `${cipher.login?.totpCodeTimeInterval ?? 30}`;

    return countdownElement;
  }

  /**
   * Keeps the countdowns of the listed verification codes up to date, and asks for a
   * fresh set of codes once one of them has expired.
   */
  private startTotpCountdown() {
    const countdownElements = Array.from(
      this.inlineMenuListContainer.querySelectorAll<HTMLElement>(".totp-countdown"),
    );
    if (!countdownElements.length) {
      return;
    }

    const updateCountdown = () => {
      const epoch = Math.round(Date.now() / 1000);
      let codeExpired = false;

      for (const countdownElement of countdownElements) {
        const intervalSeconds = Number(countdownElement.dataset.totpInterval) || 30;
        const elapsedSeconds = epoch % intervalSeconds;
        const remainingSeconds = intervalSeconds - elapsedSeconds;

        countdownElement.textContent = `${remainingSeconds}`;
        countdownElement.classList.toggle(
          "totp-countdown--expiring",
          remainingSeconds <= totpExpiryWarningSeconds,
        );
        codeExpired ||= elapsedSeconds === 0;
      }

      return codeExpired;
    };

    updateCountdown();
    this.totpCountdownInterval = globalThis.setInterval(() => {
      if (updateCountdown()) {
        this.postMessageToParent({ command: "refreshOverlayCiphers" });
      }
    }, 1000);
  }

  private clearTotpCountdown() {
    if (this.totpCountdownInterval) {
      globalThis.clearInterval(this.totpCountdownInterval);
      this.totpCountdownInterval = null;
    }
  }

  /**
   * Creates an indicator for the user that the passkey is being authenticated.
   */
  private createPasskeyAuthenticatingLoader() {
    this.isPasskeyAuthInProgress = true;
    this.resetInlineMenuContainer("authenticating");

    const passkeyAuthenticatingLoader = globalThis.document.createElement("div");
    passkeyAuthenticatingLoader.classList.add("passkey-authenticating-loader");
    passkeyAuthenticatingLoader.append(
      buildSvgDomElement(spinnerIcon),
      this.getTranslation("authenticating"),
    );

    this.inlineMenuListContainer.append(passkeyAuthenticatingLoader);
    this.reportListState();

    const sessionId = this.sessionId;
    globalThis.setTimeout(() => {
      // The inline menu may have been closed and opened again since.
      if (sessionId !== this.sessionId) {
        return;
      }

      this.isPasskeyAuthInProgress = false;
      this.postMessageToParent({ command: "checkAutofillInlineMenuButtonFocused" });
    }, 4000);
  }

  /**
   * Marks the item at the passed index as the active one.
   *
   * @param index - The index of the item, or -1 to clear the selection.
   * @param moveFocus - Identifies whether the focus should follow the selection.
   */
  private setActiveItem(index: number, moveFocus = false) {
    this.items[this.activeItemIndex]?.element.classList.remove("active");
    this.activeItemIndex = index >= 0 && index < this.items.length ? index : -1;

    const activeItem = this.items[this.activeItemIndex];
    if (activeItem) {
      activeItem.element.classList.add("active");
      activeItem.element.scrollIntoView?.({ block: "nearest" });
      if (moveFocus) {
        activeItem.button.focus();
      }
    }

    this.reportListState();
  }

  /**
   * Moves the selection to the next or previous item, wrapping around at either end.
   *
   * @param direction - The direction to move the selection in.
   * @param moveFocus - Identifies whether the focus should follow the selection.
   */
  private moveActiveItem(direction: 1 | -1, moveFocus = false) {
    const itemCount = this.items.length;
    if (!itemCount) {
      return;
    }

    if (this.activeItemIndex === -1) {
      this.setActiveItem(direction === 1 ? 0 : itemCount - 1, moveFocus);
      return;
    }

    this.setActiveItem((this.activeItemIndex + direction + itemCount) % itemCount, moveFocus);
  }

  /**
   * Handles a key that was pressed within the focused field and passed on by the
   * background script. This is what allows the list to be operated while the field
   * keeps the focus, in the way that a native autocomplete dropdown is.
   *
   * @param message - The message containing the key that was pressed.
   */
  private handleKeyboardCommand({ key }: AutofillInlineMenuListKeyboardCommandMessage) {
    if (!this.isInitialized) {
      return;
    }

    const keyboardCommands: Record<InlineMenuKeyboardCommand, () => void> = {
      ArrowDown: () => this.moveActiveItem(1),
      ArrowUp: () => this.moveActiveItem(-1),
      Enter: () => this.items[this.activeItemIndex]?.activate(),
    };

    keyboardCommands[key]?.();
  }

  /**
   * Handles the keys pressed while the list itself holds the focus.
   *
   * @param event - The keydown event.
   */
  private handleContainerKeyDown = (event: KeyboardEvent) => {
    /**
     * Reject synthetic events (not originating from the user agent)
     */
    if (!EventSecurity.isEventTrusted(event) || !(event.target instanceof HTMLElement)) {
      return;
    }

    if (event.code === "ArrowDown" || event.code === "ArrowUp") {
      const focusedItemIndex = this.items.findIndex(
        (item) => item.element === event.target || item.element.contains(event.target as Node),
      );
      if (focusedItemIndex !== -1) {
        this.activeItemIndex = focusedItemIndex;
      }

      this.moveActiveItem(event.code === "ArrowDown" ? 1 : -1, true);
      return;
    }

    const cipherRow = event.target.closest(".inline-menu-list-actions-item");
    if (event.code === "ArrowRight" && event.target.classList.contains("fill-cipher-button")) {
      cipherRow?.querySelector<HTMLElement>(".view-cipher-button")?.focus();
      return;
    }

    if (event.code === "ArrowLeft" && event.target.classList.contains("view-cipher-button")) {
      cipherRow?.querySelector<HTMLElement>(".fill-cipher-button")?.focus();
    }
  };

  /**
   * Keeps a press of the pointer within the list from taking the focus away from the
   * field. The click that follows is unaffected.
   *
   * @param event - The mousedown event.
   */
  private handleContainerMouseDown = (event: MouseEvent) => {
    event.preventDefault();
  };

  /**
   * Tells the background script how many items the list holds and whether one of them is
   * selected. The frame of the focused field uses this to decide whether a key press
   * belongs to the list.
   */
  private reportListState() {
    this.reportListSize();

    const itemCount = this.items.length;
    const hasSelection = this.activeItemIndex !== -1;
    if (this.reportedItemCount === itemCount && this.reportedHasSelection === hasSelection) {
      return;
    }

    this.reportedItemCount = itemCount;
    this.reportedHasSelection = hasSelection;
    this.postMessageToParent({
      command: "updateAutofillInlineMenuListState",
      listState: { itemCount, hasSelection },
    });
  }

  /**
   * Validates whether the inline menu list iframe is currently focused.
   * If not focused, will check if the button element is focused.
   */
  private checkInlineMenuListFocused() {
    if (!this.isInitialized) {
      return;
    }
    if (globalThis.document.hasFocus()) {
      return;
    }

    if (this.isListHovered()) {
      globalThis.document.addEventListener(EVENTS.MOUSEOUT, this.handleMouseOutEvent);
      return;
    }

    this.postMessageToParent({ command: "checkAutofillInlineMenuButtonFocused" });
  }

  /**
   * Triggers a re-check of the list's focus status when the mouse leaves the list.
   */
  private handleMouseOutEvent = () => {
    globalThis.document.removeEventListener(EVENTS.MOUSEOUT, this.handleMouseOutEvent);
    this.checkInlineMenuListFocused();
  };

  /**
   * Validates whether the inline menu list iframe is currently hovered.
   */
  private isListHovered = () => {
    const hoveredElement = this.inlineMenuListContainer?.querySelector(":hover");
    return !!(
      hoveredElement &&
      (hoveredElement === this.inlineMenuListContainer ||
        this.inlineMenuListContainer.contains(hoveredElement))
    );
  };

  /**
   * Focuses the inline menu list iframe. The selected item receives the focus,
   * or the first item if nothing is selected.
   */
  private focusInlineMenuList() {
    if (!this.isInitialized || !this.items.length) {
      return;
    }
    this.inlineMenuListContainer.setAttribute("role", "dialog");
    this.inlineMenuListContainer.setAttribute("aria-modal", "true");

    this.setActiveItem(Math.max(this.activeItemIndex, 0), true);
  }

  /**
   * Sets up the global listeners for the inline menu list iframe.
   */
  private setupInlineMenuListGlobalListeners() {
    this.setupGlobalListeners(this.inlineMenuListWindowMessageHandlers);
  }

  /**
   * Handles the resize observer event. The size of the list is reported right after it is
   * rendered, so this only catches what changes its size afterwards.
   *
   * @param entries - The resize observer entries.
   */
  private handleResizeObserver = (entries: ResizeObserverEntry[]) => {
    if (entries.some((entry) => entry.target === this.inlineMenuListContainer)) {
      this.reportListSize();
    }
  };

  /**
   * Reports the size of the list. The list is sized on the page to whatever its content
   * takes up, so both dimensions are reported whenever they change. This is done as soon
   * as the list has rendered rather than once the browser notices the change in size,
   * which would be a frame later.
   *
   * The width is only ever allowed to grow while the list is open. Rows dropping out as
   * the user types would otherwise make the list jump around.
   */
  private reportListSize() {
    if (!this.isInitialized || !this.inlineMenuListContainer) {
      return;
    }

    // The content rect leaves out the padding, and rounding the size down would
    // truncate the text of the widest row.
    const containerRect = this.inlineMenuListContainer.getBoundingClientRect();
    const height = Math.ceil(containerRect.height);
    const width = Math.ceil(containerRect.width);
    if (height > 0 && width > this.widestReportedWidth) {
      this.widestReportedWidth = width;
      this.inlineMenuListContainer.style.minWidth = `${width}px`;
    }

    const reportedSize = `${Math.max(width, this.widestReportedWidth)}x${height}`;
    if (reportedSize === this.lastReportedSize) {
      return;
    }

    this.lastReportedSize = reportedSize;
    this.postMessageToParent({
      command: "updateAutofillInlineMenuListHeight",
      styles: {
        height: `${height}px`,
        width: `${Math.max(width, this.widestReportedWidth)}px`,
      },
    });
  }

  /**
   * Identifies if the current focused field is filled by a login cipher.
   */
  private isFilledByLoginCipher = () => {
    return this.inlineMenuFillType === CipherType.Login;
  };

  /**
   * Identifies if the current focused field is filled by a card cipher.
   */
  private isFilledByCardCipher = () => {
    return this.inlineMenuFillType === CipherType.Card;
  };

  /**
   * Identifies if the current focused field is filled by an identity cipher.
   */
  private isFilledByIdentityCipher = () => {
    return this.inlineMenuFillType === CipherType.Identity;
  };
}
