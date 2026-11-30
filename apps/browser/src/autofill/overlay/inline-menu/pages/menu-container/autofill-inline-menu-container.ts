import { EVENTS } from "@bitwarden/common/autofill/constants";

import { generateRandomChars, setElementStyles } from "../../../../utils";
import {
  InitAutofillInlineMenuElementMessage,
  AutofillInlineMenuContainerWindowMessageHandlers,
  AutofillInlineMenuContainerWindowMessage,
  AutofillInlineMenuContainerPortMessage,
} from "../../abstractions/autofill-inline-menu-container";

/**
 * Allowlist of commands that can be sent to the background script.
 */
const ALLOWED_BG_COMMANDS = new Set<string>([
  "addNewVaultItem",
  "autofillInlineMenuBlurred",
  "autofillInlineMenuButtonClicked",
  "autofillInlineMenuPageReady",
  "checkAutofillInlineMenuButtonFocused",
  "checkInlineMenuButtonFocused",
  "fillAutofillInlineMenuCipher",
  "fillGeneratedPassword",
  "redirectAutofillInlineMenuFocusOut",
  "refreshGeneratedPassword",
  "refreshOverlayCiphers",
  "triggerDelayedAutofillInlineMenuClosure",
  "updateAutofillInlineMenuColorScheme",
  "updateAutofillInlineMenuListHeight",
  "updateAutofillInlineMenuListState",
  "unlockVault",
  "viewSelectedCipher",
]);

export class AutofillInlineMenuContainer {
  private readonly setElementStyles = setElementStyles;
  private port: chrome.runtime.Port | null = null;
  /** Non-null asserted. */
  private portName!: string;
  private inlineMenuPageIframe: HTMLIFrameElement | null = null;
  private inlineMenuPageIframeLoaded = false;
  /** The initialization that is held back until the inline menu page has loaded. */
  private pendingInitMessage: InitAutofillInlineMenuElementMessage | null = null;
  private token: string;
  private readonly extensionOrigin: string;
  private readonly iframeStyles: Partial<CSSStyleDeclaration> = {
    all: "initial",
    position: "fixed",
    top: "0",
    left: "0",
    width: "100%",
    height: "100%",
    display: "block",
    zIndex: "2147483647",
    lineHeight: "0",
    overflow: "hidden",
    visibility: "visible",
    clipPath: "none",
    pointerEvents: "auto",
    margin: "0",
    padding: "0",
    colorScheme: "auto",
  };
  private readonly defaultIframeAttributes: Record<string, string> = {
    src: "",
    title: "",
    sandbox: "allow-scripts",
    credentialless: "",
    allowtransparency: "true",
    tabIndex: "-1",
  };
  private readonly windowMessageHandlers: AutofillInlineMenuContainerWindowMessageHandlers = {
    initAutofillInlineMenuButton: (message: InitAutofillInlineMenuElementMessage) =>
      this.handleInitInlineMenuIframe(message),
    initAutofillInlineMenuList: (message: InitAutofillInlineMenuElementMessage) =>
      this.handleInitInlineMenuIframe(message),
  };
  /** The inline menu pages that can be loaded ahead of the inline menu being opened. */
  private readonly preloadableInlineMenuPages: Record<string, string> = {
    "#button": "overlay/menu-button.html",
    "#list": "overlay/menu-list.html",
  };

  constructor() {
    this.token = generateRandomChars(32);
    // Read from the runtime directly. The browser API wrapper brings most of the platform
    // along with it, and this page has to load every time the inline menu opens.
    this.extensionOrigin = chrome.runtime.getURL("")?.slice(0, -1);
    globalThis.addEventListener("message", this.handleWindowMessage);
    this.preloadInlineMenuPage();
  }

  /**
   * Loads the inline menu page ahead of it being asked for. Loading the page is by far the
   * slowest part of opening the inline menu, so it is done as soon as this container exists
   * rather than when a field is focused. The page shows nothing until it is initialized.
   */
  private preloadInlineMenuPage() {
    const inlineMenuPage = this.preloadableInlineMenuPages[globalThis.location?.hash];
    if (inlineMenuPage) {
      this.createInlineMenuPageIframe(chrome.runtime.getURL(inlineMenuPage));
    }
  }

  /**
   * Creates the iframe that presents the inline menu page.
   *
   * @param iframeUrl - The url of the inline menu page.
   */
  private createInlineMenuPageIframe(iframeUrl: string) {
    this.defaultIframeAttributes.src = iframeUrl;
    this.inlineMenuPageIframeLoaded = false;

    const inlineMenuPageIframe = globalThis.document.createElement("iframe");
    this.setElementStyles(inlineMenuPageIframe, this.iframeStyles, true);
    for (const [attribute, value] of Object.entries(this.defaultIframeAttributes)) {
      inlineMenuPageIframe.setAttribute(attribute, value);
    }
    inlineMenuPageIframe.addEventListener(EVENTS.LOAD, this.handleInlineMenuPageIframeLoad);

    this.inlineMenuPageIframe = inlineMenuPageIframe;
    globalThis.document.body.appendChild(inlineMenuPageIframe);

    return inlineMenuPageIframe;
  }

  /**
   * Initializes the inline menu page once it has loaded, if that was asked for by then.
   */
  private handleInlineMenuPageIframeLoad = () => {
    this.inlineMenuPageIframeLoaded = true;
    if (this.pendingInitMessage) {
      const message = this.pendingInitMessage;
      this.pendingInitMessage = null;
      this.setupPortMessageListener(message);
    }
  };

  /**
   * Handles initialization of the iframe used to display the inline menu. The container
   * stays around between the times that the inline menu is shown, so this is called each
   * time the inline menu opens and sets the page up from scratch every time.
   *
   * @param message - The message containing the iframe url and page title.
   */
  private handleInitInlineMenuIframe(message: InitAutofillInlineMenuElementMessage) {
    const expectedOrigin = message.extensionOrigin || this.extensionOrigin;

    if (!this.isExtensionUrlWithOrigin(message.iframeUrl, expectedOrigin)) {
      return;
    }

    if (message.styleSheetUrl && !this.isExtensionUrlWithOrigin(message.styleSheetUrl)) {
      return;
    }

    this.portName = message.portName;

    if (this.inlineMenuPageIframe && this.defaultIframeAttributes.src !== message.iframeUrl) {
      this.inlineMenuPageIframe.removeEventListener(
        EVENTS.LOAD,
        this.handleInlineMenuPageIframeLoad,
      );
      this.inlineMenuPageIframe.remove();
      this.inlineMenuPageIframe = null;
    }

    const inlineMenuPageIframe =
      this.inlineMenuPageIframe ?? this.createInlineMenuPageIframe(message.iframeUrl);
    this.defaultIframeAttributes.title = message.pageTitle;
    inlineMenuPageIframe.setAttribute("title", message.pageTitle);

    if (!this.inlineMenuPageIframeLoaded) {
      this.pendingInitMessage = message;
      return;
    }

    this.setupPortMessageListener(message);
  }

  /**
   * Handles the inline menu being closed. The page is told to let go of what it was
   * showing, and the connection to the background script is dropped until the inline
   * menu is opened again.
   *
   * @param message - The message that was sent by the content script.
   */
  private handleResetInlineMenuPage(message: AutofillInlineMenuContainerWindowMessage) {
    this.pendingInitMessage = null;
    this.postMessageToInlineMenuPage(message);
    this.disconnectPort();
  }

  private disconnectPort() {
    this.port?.onDisconnect.removeListener(this.handlePortDisconnect);
    this.port?.disconnect();
    this.port = null;
  }

  private handlePortDisconnect = (port: chrome.runtime.Port) => {
    if (port === this.port) {
      this.port = null;
    }
  };

  /**
   * Validates that a URL uses an extension protocol and matches the expected extension origin.
   * If no expectedOrigin is provided, validates against the URL's own origin.
   *
   * @param url - The URL to validate.
   */
  private isExtensionUrlWithOrigin(url: string, expectedOrigin?: string): boolean {
    if (!url) {
      return false;
    }
    try {
      const urlObj = new URL(url);
      const extensionProtocols = new Set([
        "chrome-extension:",
        "moz-extension:",
        "safari-web-extension:",
      ]);
      const isExtensionProtocol = extensionProtocols.has(urlObj.protocol);

      if (!isExtensionProtocol) {
        return false;
      }

      const originToValidate = expectedOrigin ?? urlObj.origin;
      return urlObj.origin === originToValidate || urlObj.href.startsWith(originToValidate + "/");
    } catch {
      return false;
    }
  }

  /**
   * Sets up the port message listener for the inline menu page.
   *
   * @param message - The message containing the port name.
   */
  private setupPortMessageListener = (message: InitAutofillInlineMenuElementMessage) => {
    // Each time the inline menu opens it gets a connection of its own.
    this.disconnectPort();
    this.port = chrome.runtime.connect({ name: this.portName });
    this.port.onDisconnect.addListener(this.handlePortDisconnect);
    const initMessage = { ...message, token: this.token };
    this.postMessageToInlineMenuPageUnsafe(initMessage);
  };

  /**
   * Posts a message to the inline menu page iframe.
   *
   * @param message - The message to post.
   */
  private postMessageToInlineMenuPage(message: AutofillInlineMenuContainerWindowMessage) {
    if (this.inlineMenuPageIframe?.contentWindow) {
      const messageWithToken = { ...message, token: this.token };
      this.postMessageToInlineMenuPageUnsafe(messageWithToken);
    }
  }

  /**
   * Posts a message to the inline menu page iframe without token validation.
   *
   * UNSAFE: Bypasses token authentication and sends raw messages. Only use internally
   * when sending trusted messages (e.g., initialization) or when token validation
   * would create circular dependencies. External callers should use postMessageToInlineMenuPage().
   *
   * @param message - The message to post.
   */
  private postMessageToInlineMenuPageUnsafe(message: Record<string, unknown>) {
    if (this.inlineMenuPageIframe?.contentWindow) {
      this.inlineMenuPageIframe.contentWindow.postMessage(message, "*");
    }
  }

  /**
   * Posts a message from the inline menu iframe to the background script.
   *
   * @param message - The message to post.
   */
  private postMessageToBackground(message: AutofillInlineMenuContainerPortMessage) {
    if (!this.port) {
      return;
    }

    if (message.command && !ALLOWED_BG_COMMANDS.has(message.command)) {
      return;
    }

    this.port.postMessage(message);
  }

  /**
   * Handles window messages, routing them to the appropriate handler.
   *
   * @param event - The message event.
   */
  private handleWindowMessage = (event: MessageEvent<AutofillInlineMenuContainerWindowMessage>) => {
    const message = event.data;
    if (!message?.command) {
      return;
    }
    if (this.isForeignWindowMessage(event)) {
      return;
    }

    if (this.windowMessageHandlers[message.command]) {
      // only accept init messages from extension origin or parent window
      if (
        (message.command === "initAutofillInlineMenuButton" ||
          message.command === "initAutofillInlineMenuList") &&
        !this.isMessageFromExtensionOrigin(event) &&
        !this.isMessageFromParentWindow(event)
      ) {
        return;
      }
      this.windowMessageHandlers[message.command](message);
      return;
    }

    if (this.isMessageFromParentWindow(event)) {
      if (message.command === "resetAutofillInlineMenuPage") {
        this.handleResetInlineMenuPage(message);
        return;
      }

      // messages from parent window are trusted and forwarded to iframe
      this.postMessageToInlineMenuPage(message);
      return;
    }

    // messages from iframe to background require object identity verification with a contentWindow check and token auth
    if (this.isMessageFromInlineMenuPageIframe(event)) {
      if (this.isValidSessionToken(message)) {
        this.postMessageToBackground(message);
      }
      return;
    }
  };

  /**
   * Identifies if the message is from a foreign window. A foreign window message is
   * considered as any message that does not have a portKey, is not from the parent window,
   * or is not from the inline menu page iframe.
   *
   * @param event - The message event.
   */
  private isForeignWindowMessage(event: MessageEvent<AutofillInlineMenuContainerWindowMessage>) {
    if (!event.data?.portKey) {
      return true;
    }

    if (this.isMessageFromParentWindow(event)) {
      return false;
    }

    return !this.isMessageFromInlineMenuPageIframe(event);
  }

  /**
   * Identifies if the message is from the parent window.
   *
   * @param event - The message event.
   */
  private isMessageFromParentWindow(
    event: MessageEvent<AutofillInlineMenuContainerWindowMessage>,
  ): boolean {
    return globalThis.parent === event.source;
  }

  /**
   * Identifies if the message is from the inline menu page iframe.
   *
   * @param event - The message event.
   */
  private isMessageFromInlineMenuPageIframe(
    event: MessageEvent<AutofillInlineMenuContainerWindowMessage>,
  ): boolean {
    if (!this.inlineMenuPageIframe) {
      return false;
    }
    // only trust the specific iframe we created
    return this.inlineMenuPageIframe.contentWindow === event.source;
  }

  /**
   * Validates that the message contains a valid session token.
   * The session token is generated when the container is created and is refreshed
   * every time the inline menu container is recreated.
   *
   */
  private isValidSessionToken(message: { token: string }): boolean {
    if (!this.token || !message?.token || !message?.token.length) {
      return false;
    }
    return message.token === this.token;
  }

  /**
   * Validates that a message event originates from the extension.
   *
   * @param event - The message event to validate.
   * @returns True if the message is from the extension origin.
   */
  private isMessageFromExtensionOrigin(event: MessageEvent): boolean {
    try {
      if (event.origin === "null") {
        return false;
      }
      return event.origin === this.extensionOrigin;
    } catch {
      return false;
    }
  }
}
