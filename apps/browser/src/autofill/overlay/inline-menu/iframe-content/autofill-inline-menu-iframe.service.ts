import { EVENTS } from "@bitwarden/common/autofill/constants";
import { ThemeTypes } from "@bitwarden/common/platform/enums";

import { BrowserApi } from "../../../../platform/browser/browser-api";
import { InlineMenuListAnchor } from "../../../background/abstractions/overlay.background";
import { AutofillOverlayPort } from "../../../enums/autofill-overlay.enum";
import { sendExtensionMessage, setElementStyles } from "../../../utils";
import {
  BackgroundPortMessageHandlers,
  AutofillInlineMenuIframeService as AutofillInlineMenuIframeServiceInterface,
  AutofillInlineMenuIframeExtensionMessage,
} from "../abstractions/autofill-inline-menu-iframe.service";

/** How long the page within the iframe gets to report in after it was connected. */
const pageReadyTimeLimit = 1200;
/** How often the iframe is loaded anew for a page that fails to report in. */
const maxIframeRebuilds = 1;
/** The age from which a connection is bound to be known to the background script. */
const staleConnectionThreshold = 500;

export class AutofillInlineMenuIframeService implements AutofillInlineMenuIframeServiceInterface {
  private readonly setElementStyles = setElementStyles;
  private readonly sendExtensionMessage = sendExtensionMessage;
  private port: chrome.runtime.Port | null = null;
  private portKey?: string;
  private readonly extensionOrigin: string;
  private iframeMutationObserver: MutationObserver;
  /**
   *  Initialized in initMenuIframe which makes it safe to assert non null by lifecycle.
   */
  private iframe!: HTMLIFrameElement;
  /** The window of the iframe as it was when it last finished loading. */
  private loadedIframeWindow: Window | null = null;
  /** Identifies whether the inline menu element is meant to be showing. */
  private isOpen = false;
  private portConnectedAt = 0;
  /** Runs out when the page within the iframe fails to report in after being connected. */
  private pageReadyTimeout: number | NodeJS.Timeout | null = null;
  private iframeRebuildCount = 0;
  private ariaAlertElement?: HTMLDivElement;
  private ariaAlertTimeout: number | NodeJS.Timeout | null = null;
  /** The list is placed against the focused field and sizes itself to its content. */
  private readonly isListIframe: boolean;
  private listAnchor: InlineMenuListAnchor | null = null;
  private listPosition: { top: number; left: number } | null = null;
  private listSize: { width: number; height: number } = { width: 0, height: 0 };
  private iframeStyles: Partial<CSSStyleDeclaration> = {
    all: "initial",
    position: "fixed",
    display: "block",
    zIndex: "2147483647",
    lineHeight: "0",
    overflow: "hidden",
    transition: "none",
    visibility: "visible",
    clipPath: "none",
    pointerEvents: "auto",
    margin: "0",
    padding: "0",
    colorScheme: "normal",
    opacity: "0",
  };
  private defaultIframeAttributes: Record<string, string> = {
    src: "",
    title: "",
    credentialless: "",
    allowtransparency: "true",
    tabIndex: "-1",
    scrolling: "no",
  };
  private foreignMutationsCount = 0;
  private mutationObserverIterations = 0;
  private mutationObserverIterationsResetTimeout: number | NodeJS.Timeout | null = null;
  private readonly backgroundPortMessageHandlers: BackgroundPortMessageHandlers = {
    initAutofillInlineMenuButton: ({ message }) => this.initAutofillInlineMenu(message),
    initAutofillInlineMenuList: ({ message }) => this.initAutofillInlineMenu(message),
    updateAutofillInlineMenuPosition: ({ message }) =>
      this.updateIframePosition(message.styles, message.anchor),
    toggleAutofillInlineMenuHidden: ({ message }) =>
      this.handleToggleInlineMenuHidden(message.styles),
    updateAutofillInlineMenuColorScheme: () => this.updateAutofillInlineMenuColorScheme(),
    triggerDelayedAutofillInlineMenuClosure: () => this.handleDelayedAutofillInlineMenuClosure(),
    fadeInAutofillInlineMenuIframe: () => this.handleFadeInInlineMenuIframe(),
    autofillInlineMenuPageReady: () => this.handlePageReady(),
    updateAutofillInlineMenuGeneratedPassword: ({ message }) =>
      this.handleUpdateGeneratedPassword(message),
  };

  constructor(
    private shadow: ShadowRoot,
    private portName: string,
    private initStyles: Partial<CSSStyleDeclaration>,
    private iframeTitle: string,
    private ariaAlert?: string,
  ) {
    this.extensionOrigin = BrowserApi.getRuntimeURL("")?.slice(0, -1);
    this.isListIframe = portName === AutofillOverlayPort.List;
    this.iframeMutationObserver = new MutationObserver(this.handleMutations);
  }

  /**
   * Handles initialization of the iframe which includes applying initial styles
   * to the iframe, setting the source, and adding listener that connects the
   * iframe to the background script each time it loads. Can conditionally
   * create an aria alert element to announce to screen readers when the iframe
   * is loaded. The end result is append to the shadowDOM of the custom element
   * that is declared.
   */
  initMenuIframe() {
    // The fragment tells the container which page to load ahead of the inline menu opening.
    this.defaultIframeAttributes.src = BrowserApi.getRuntimeURL(
      `overlay/menu.html#${this.isListIframe ? "list" : "button"}`,
    );
    this.defaultIframeAttributes.title = this.iframeTitle;
    // The iframe is put in the page ahead of the inline menu being opened, and stays there
    // while it is closed. Until it is placed it takes up no room and cannot be interacted
    // with, as it would otherwise sit over the page at the default size of an iframe.
    this.iframeStyles = {
      ...this.iframeStyles,
      ...this.initStyles,
      visibility: "hidden",
      opacity: "0",
      width: "0px",
      height: "0px",
      pointerEvents: "none",
    };

    this.iframe = this.createIframe();

    if (this.ariaAlert) {
      this.createAriaAlertElement();
    }

    this.shadow.appendChild(this.iframe);
    this.observeIframe();
  }

  /**
   * Creates the iframe that holds the inline menu page, styled as it currently should be.
   */
  private createIframe() {
    const iframe = globalThis.document.createElement("iframe");
    for (const [attribute, value] of Object.entries(this.defaultIframeAttributes)) {
      iframe.setAttribute(attribute, value);
    }
    this.setElementStyles(iframe, this.iframeStyles, true);
    iframe.addEventListener(EVENTS.LOAD, this.handleIframeLoad);

    return iframe;
  }

  /**
   * Replaces the iframe with a new one, which loads from scratch. This is the way out
   * when the page within the iframe went away while the inline menu was closed, which
   * is what happens when the browser shuts the process of the extension down.
   */
  private rebuildIframe() {
    this.unobserveIframe();
    this.disconnectPort();
    this.loadedIframeWindow = null;
    this.portKey = undefined;

    const staleIframe = this.iframe;
    staleIframe.removeEventListener(EVENTS.LOAD, this.handleIframeLoad);
    this.iframe = this.createIframe();
    staleIframe.replaceWith(this.iframe);
    this.observeIframe();
  }

  /**
   * Creates an aria alert element that is used to announce to screen readers
   * when the iframe is loaded.
   */
  private createAriaAlertElement(assertive = false) {
    this.ariaAlertElement = globalThis.document.createElement("div");
    this.ariaAlertElement.setAttribute("role", "alert");
    this.ariaAlertElement.setAttribute("aria-live", assertive ? "assertive" : "polite");
    this.ariaAlertElement.setAttribute("aria-atomic", "true");
    this.updateElementStyles(this.ariaAlertElement, {
      position: "absolute",
      top: "-9999px",
      left: "-9999px",
      width: "1px",
      height: "1px",
      overflow: "hidden",
      opacity: "0",
      pointerEvents: "none",
    });
  }

  /**
   * Opens the inline menu element. The iframe stays loaded between the times that it is
   * shown, so opening it comes down to connecting to the background script, which responds
   * with what to present. An iframe that is still loading is connected once it is ready.
   */
  open() {
    this.isOpen = true;
    if (this.port) {
      return;
    }

    if (this.isIframeLoaded()) {
      this.setupPortMessageListener();
      return;
    }

    // An iframe that is still loading connects once it is done. One that never gets
    // there is replaced, the same as one whose page fails to report in.
    if (!this.pageReadyTimeout) {
      this.pageReadyTimeout = globalThis.setTimeout(
        this.handlePageReadyTimeout,
        pageReadyTimeLimit,
      );
    }
  }

  /**
   * Closes the inline menu element. The iframe is taken out of sight and its page is told
   * to let go of what it was showing, but both stay in place for the next time.
   */
  close() {
    this.isOpen = false;
    this.iframeRebuildCount = 0;
    this.clearAriaAlert();
    this.ariaAlertElement?.remove();
    this.resetIframePage();
    this.hideIframe();
    this.disconnectPort();
    this.clearPageReadyTimeout();
  }

  /**
   * Identifies whether the inline menu element is open or about to be.
   */
  getIsOpen() {
    return this.isOpen;
  }

  /**
   * Identifies whether the element has held on to its connection for long enough that the
   * background script is bound to know of it. If the background script does not, the
   * connection is of no use and the element has to connect anew.
   */
  hasStaleConnection() {
    return !!this.port && Date.now() - this.portConnectedAt > staleConnectionThreshold;
  }

  /**
   * Handles the page within the iframe reporting in after it was connected.
   */
  private handlePageReady() {
    this.clearPageReadyTimeout();
    this.iframeRebuildCount = 0;
  }

  /**
   * Handles the page within the iframe failing to report in. The iframe is loaded anew,
   * once, after which the inline menu opens the way it does when nothing was loaded
   * ahead of time.
   */
  private handlePageReadyTimeout = () => {
    this.pageReadyTimeout = null;
    if (!this.isOpen || this.iframeRebuildCount >= maxIframeRebuilds) {
      return;
    }

    this.iframeRebuildCount++;
    this.rebuildIframe();
  };

  private clearPageReadyTimeout() {
    if (this.pageReadyTimeout) {
      globalThis.clearTimeout(this.pageReadyTimeout);
      this.pageReadyTimeout = null;
    }
  }

  /**
   * Identifies whether the page within the iframe is ready to be initialized. Attaching
   * the iframe to the page anew gives it a new window, which then has yet to load.
   */
  private isIframeLoaded() {
    const iframeWindow = this.iframe?.contentWindow ?? null;
    return !!iframeWindow && iframeWindow === this.loadedIframeWindow;
  }

  /**
   * Handles the iframe having loaded. This happens once ahead of the inline menu being
   * opened, and again whenever the page moves the iframe around.
   */
  private handleIframeLoad = () => {
    this.loadedIframeWindow = this.iframe.contentWindow;
    if (this.isOpen) {
      this.setupPortMessageListener();
    }
  };

  /**
   * Tells the page within the iframe to let go of what it is showing.
   */
  private resetIframePage() {
    if (this.portKey && this.isIframeLoaded()) {
      this.postMessageToIFrame({ command: "resetAutofillInlineMenuPage" });
    }
  }

  private disconnectPort() {
    this.clearPageReadyTimeout();
    this.port?.onMessage.removeListener(this.handlePortMessage);
    this.port?.onDisconnect.removeListener(this.handlePortDisconnect);
    this.port?.disconnect();
    this.port = null;
  }

  /**
   * Sets up the port message listener to the extension background script. This
   * listener is used to communicate between the iframe and the background script.
   * This also facilitates announcing to screen readers when the iframe is loaded.
   */
  private setupPortMessageListener = () => {
    // Whatever the iframe was showing before has nothing to do with what it is about to show.
    this.hideIframe();
    this.disconnectPort();
    this.port = chrome.runtime.connect({ name: this.portName });
    this.portConnectedAt = Date.now();
    this.pageReadyTimeout = globalThis.setTimeout(this.handlePageReadyTimeout, pageReadyTimeLimit);
    this.port.onDisconnect.addListener(this.handlePortDisconnect);
    this.port.onMessage.addListener(this.handlePortMessage);

    if (this.ariaAlert) {
      this.announceAriaAlert(this.ariaAlert, 2000);
    }
  };

  /**
   * Announces the aria alert element to screen readers when the iframe is loaded.
   *
   * @param textContent - The text content to announce
   * @param delay - The delay before announcing the text content
   * @param triggeredByUser - Identifies whether we should present the alert regardless of field focus
   */
  private announceAriaAlert(textContent: string, delay: number, triggeredByUser = false) {
    if (!this.ariaAlertElement || !textContent) {
      return;
    }

    this.ariaAlertElement.remove();
    this.ariaAlertElement.textContent = textContent;
    this.clearAriaAlert();

    this.ariaAlertTimeout = globalThis.setTimeout(async () => {
      const isFieldFocused = await this.sendExtensionMessage("checkIsFieldCurrentlyFocused");
      if ((isFieldFocused || triggeredByUser) && this.ariaAlertElement) {
        this.shadow.appendChild(this.ariaAlertElement);
      }
      this.ariaAlertTimeout = null;
    }, delay);
  }

  /**
   * Clears any existing aria alert that could be announced.
   */
  clearAriaAlert() {
    if (this.ariaAlertTimeout) {
      clearTimeout(this.ariaAlertTimeout);
      this.ariaAlertTimeout = null;
    }
  }

  /**
   * Handles disconnecting the port message listener from the extension background
   * script. This also removes the listener that facilitates announcing to screen
   * readers when the iframe is loaded.
   *
   * @param port - The port that is disconnected
   */
  private handlePortDisconnect = (port: chrome.runtime.Port) => {
    if (port.name !== this.portName || (this.port && port !== this.port)) {
      return;
    }

    // The background script let go of the inline menu, which closes it on this end as well.
    this.isOpen = false;
    this.clearAriaAlert();
    this.resetIframePage();
    this.hideIframe();
    this.disconnectPort();
  };

  /**
   * Handles messages sent from the extension background script to the iframe.
   * Triggers behavior within the iframe as well as on the custom element that
   * contains the iframe element.
   *
   * @param message
   * @param port
   */
  private handlePortMessage = (
    message: AutofillInlineMenuIframeExtensionMessage,
    port: chrome.runtime.Port,
  ) => {
    if (port.name !== this.portName) {
      return;
    }

    if (this.backgroundPortMessageHandlers[message.command]) {
      this.backgroundPortMessageHandlers[message.command]({ message, port });
      return;
    }

    this.postMessageToIFrame(message);
  };

  /**
   * Handles the initialization of the autofill inline menu. This includes setting
   * the port key and sending a message to the iframe to initialize the inline menu.
   *
   * @param message
   * @private
   */
  private initAutofillInlineMenu(message: AutofillInlineMenuIframeExtensionMessage) {
    this.portKey = message.portKey;
    if (message.command === "initAutofillInlineMenuList") {
      this.initAutofillInlineMenuList(message);
      return;
    }

    this.postMessageToIFrame(message);
  }

  /**
   * Handles initialization of the autofill inline menu list. This includes setting
   * the theme and sending a message to the iframe to initialize the inline menu.
   *
   * @param message - The message sent from the iframe
   */
  private initAutofillInlineMenuList(message: AutofillInlineMenuIframeExtensionMessage) {
    const { theme } = message;
    let borderColor: string | undefined;
    let verifiedTheme = theme;
    if (verifiedTheme === ThemeTypes.System) {
      verifiedTheme = globalThis.matchMedia("(prefers-color-scheme: dark)").matches
        ? ThemeTypes.Dark
        : ThemeTypes.Light;
    }

    if (verifiedTheme === ThemeTypes.Dark) {
      borderColor = "rgb(63, 68, 79)";
    }
    if (borderColor) {
      this.updateElementStyles(this.iframe, { borderColor });
    }

    message.theme = verifiedTheme;
    this.postMessageToIFrame(message);
  }

  private postMessageToIFrame(message: any) {
    this.iframe.contentWindow?.postMessage(
      { portKey: this.portKey, ...message },
      this.extensionOrigin,
    );
  }

  /**
   * Updates the position of the iframe element and reveals it. Will also announce
   * to screen readers that the iframe is open.
   *
   * The button is placed exactly where the background script says. The list is anchored to
   * the focused field instead: the background script supplies the bounds of the field and
   * the list reports its own size, and the placement is worked out here, where the size of
   * the viewport is known.
   *
   * @param styles - The position or size styles to apply to the iframe
   * @param anchor - The bounds of the focused field that the list is placed against
   */
  private updateIframePosition(
    styles?: Partial<CSSStyleDeclaration>,
    anchor?: InlineMenuListAnchor | null,
  ) {
    if (!styles || !globalThis.document.hasFocus()) {
      return;
    }

    if (this.isListIframe) {
      this.updateListIframePosition(styles, anchor);
      return;
    }

    this.updateElementStyles(this.iframe, {
      ...styles,
      visibility: "visible",
      opacity: "1",
      pointerEvents: "auto",
    });

    const elementHeightCompletelyInViewport = this.isElementCompletelyWithinViewport(
      this.iframe.getBoundingClientRect(),
    );

    if (!elementHeightCompletelyInViewport) {
      this.forceCloseInlineMenu();
      return;
    }

    if (this.ariaAlert) {
      this.announceAriaAlert(this.ariaAlert, 2000);
    }
  }

  /**
   * Places the list against the focused field. The list opens below the field, lined up
   * with its far edge, and moves above it when there is no room left below. It is kept
   * within the horizontal bounds of the viewport, and stays out of sight for as long as it
   * has nothing to show.
   *
   * @param styles - The position or size styles reported for the list
   * @param anchor - The bounds of the focused field
   */
  private updateListIframePosition(
    styles: Partial<CSSStyleDeclaration>,
    anchor?: InlineMenuListAnchor | null,
  ) {
    // A field that was taken out of the page or hidden has no bounds to speak of. Placing
    // the list against those would put it in the corner of the page.
    if (anchor && (anchor.right <= anchor.left || anchor.bottom <= anchor.top)) {
      this.listPosition = null;
      this.listAnchor = null;
      this.updateElementStyles(this.iframe, { opacity: "0", pointerEvents: "none" });
      return;
    }

    const top = parseFloat(styles.top ?? "");
    const left = parseFloat(styles.left ?? "");
    if (!Number.isNaN(top) && !Number.isNaN(left)) {
      this.listPosition = { top, left };
      this.listAnchor = anchor ?? null;
    }

    const width = parseFloat(styles.width ?? "");
    const height = parseFloat(styles.height ?? "");
    if (!Number.isNaN(height)) {
      this.listSize = { width: Number.isNaN(width) ? this.listSize.width : width, height };
    }

    const { width: listWidth, height: listHeight } = this.listSize;
    if (!this.listPosition || listWidth <= 0 || listHeight <= 0) {
      this.updateElementStyles(this.iframe, { opacity: "0", pointerEvents: "none" });
      return;
    }

    // The border of the iframe is drawn outside of the size reported by the list.
    const borderWidth = 2;
    const viewportMargin = 4;
    const [viewportHeight, viewportWidth] = this.getViewportSize();
    const outerWidth = listWidth + borderWidth;
    const outerHeight = listHeight + borderWidth;

    let placedTop = this.listPosition.top;
    if (this.listAnchor && placedTop + outerHeight > viewportHeight - viewportMargin) {
      const gap = this.listPosition.top - this.listAnchor.bottom;
      const topWhenAbove = this.listAnchor.top - gap - outerHeight;
      if (topWhenAbove >= viewportMargin) {
        placedTop = topWhenAbove;
      }
    }

    const placedLeft = Math.max(
      viewportMargin,
      Math.min(this.getListLeft(outerWidth), viewportWidth - outerWidth - viewportMargin),
    );

    this.updateElementStyles(this.iframe, {
      top: `${Math.round(placedTop)}px`,
      left: `${Math.round(placedLeft)}px`,
      width: `${listWidth}px`,
      height: `${listHeight}px`,
      visibility: "visible",
      opacity: "1",
      pointerEvents: "auto",
    });

    if (!this.isElementCompletelyWithinViewport(this.iframe.getBoundingClientRect())) {
      this.forceCloseInlineMenu();
    }
  }

  /**
   * Lines the list up with the far edge of the field, which is where the inline menu button
   * sits. What follows a field on a page, such as the label and the start of the next field,
   * mostly sits near its leading edge, so this is what leaves the most of it in view and
   * within reach. A list that is wider than the field starts at the leading edge instead,
   * so that it does not stick out ahead of the field.
   *
   * @param outerWidth - The width of the list, including its border
   */
  private getListLeft(outerWidth: number): number {
    if (!this.listAnchor) {
      return this.listPosition?.left ?? 0;
    }

    const { left, right } = this.listAnchor;
    const isRightToLeft =
      globalThis.getComputedStyle(globalThis.document.documentElement).direction === "rtl";

    return isRightToLeft ? Math.min(left, right - outerWidth) : Math.max(left, right - outerWidth);
  }

  /**
   * The bounds that the iframe currently takes up within the page.
   */
  getIframeRect(): DOMRect | null {
    return this.iframe?.getBoundingClientRect() ?? null;
  }

  /**
   * Check if element is completely within the browser viewport.
   */
  private isElementCompletelyWithinViewport(elementPosition: DOMRect) {
    // An element that lacks size should be considered within the viewport
    if (!elementPosition.height || !elementPosition.width) {
      return true;
    }

    const [viewportHeight, viewportWidth] = this.getViewportSize();

    const rightSideIsWithinViewport = (elementPosition.right || 0) <= viewportWidth;
    const leftSideIsWithinViewport = (elementPosition.left || 0) >= 0;
    const topSideIsWithinViewport = (elementPosition.top || 0) >= 0;
    const bottomSideIsWithinViewport = (elementPosition.bottom || 0) <= viewportHeight;

    return (
      rightSideIsWithinViewport &&
      leftSideIsWithinViewport &&
      topSideIsWithinViewport &&
      bottomSideIsWithinViewport
    );
  }

  /** Use Visual Viewport API if available (better for mobile/zoom) */
  private getViewportSize(): [
    VisualViewport["height"] | Window["innerHeight"],
    VisualViewport["width"] | Window["innerWidth"],
  ] {
    if ("visualViewport" in globalThis.window && globalThis.window.visualViewport) {
      return [globalThis.window.visualViewport.height, globalThis.window.visualViewport.width];
    }

    return [globalThis.window.innerHeight, globalThis.window.innerWidth];
  }

  /**
   * Gets the page color scheme meta tag and sends a message to the iframe
   * to update its color scheme. Will default to "normal" if the meta tag
   * does not exist.
   */
  private updateAutofillInlineMenuColorScheme() {
    const colorSchemeValue = globalThis.document
      .querySelector("meta[name='color-scheme']")
      ?.getAttribute("content");

    this.postMessageToIFrame({
      command: "updateAutofillInlineMenuColorScheme",
      colorScheme: colorSchemeValue || "normal",
    });
  }

  /**
   * Accepts an element and updates the styles for that element. This method
   * will also unobserve the element if it is the iframe element. This is
   * done to ensure that we do not trigger the mutation observer when we
   * update the styles for the iframe.
   *
   * @param customElement - The element to update the styles for
   * @param styles - The styles to apply to the element
   */
  private updateElementStyles(customElement: HTMLElement, styles?: Partial<CSSStyleDeclaration>) {
    if (!customElement || !styles) {
      return;
    }

    this.unobserveIframe();

    this.setElementStyles(customElement, styles, true);
    if (customElement === this.iframe) {
      this.iframeStyles = { ...this.iframeStyles, ...styles };
    }

    this.observeIframe();
  }

  /**
   * Triggers a forced closure of the autofill inline menu. This is used when the
   * mutation observer is triggered excessively.
   */
  private forceCloseInlineMenu() {
    void this.sendExtensionMessage("closeAutofillInlineMenu", { forceCloseInlineMenu: true });
  }

  /**
   * Takes the iframe out of sight and forgets where it was placed and how large its
   * content was, so that none of it carries over to the next time it is shown.
   */
  private hideIframe() {
    this.listPosition = null;
    this.listAnchor = null;
    this.listSize = { width: 0, height: 0 };
    // Hidden outright, rather than only made transparent, so that assistive technology
    // does not come across an empty frame on every page that has a field to fill.
    this.updateElementStyles(this.iframe, {
      display: "block",
      visibility: "hidden",
      opacity: "0",
      height: "0px",
      pointerEvents: "none",
    });
  }

  /**
   * Identifies whether the iframe has something to show. The list has nothing to show
   * until it has reported the size of its content and has been placed against the field.
   */
  private canRevealIframe() {
    if (!this.isListIframe) {
      return true;
    }

    return !!this.listPosition && this.listSize.width > 0 && this.listSize.height > 0;
  }

  /**
   * Reveals the inline menu iframe. Triggered by the background context once the
   * iframe has been positioned. The iframe appears at once, without a transition.
   */
  private handleFadeInInlineMenuIframe() {
    if (!this.canRevealIframe()) {
      return;
    }

    this.updateElementStyles(this.iframe, {
      display: "block",
      visibility: "visible",
      opacity: "1",
      pointerEvents: "auto",
    });
  }

  /**
   * Shows or hides the iframe as instructed by the background context, which hides the
   * inline menu while the page is scrolled or resized. A list that has nothing to show
   * stays out of sight regardless.
   *
   * @param styles - The display and opacity styles to apply to the iframe
   */
  private handleToggleInlineMenuHidden(styles?: Partial<CSSStyleDeclaration>) {
    if (!styles) {
      return;
    }

    // An iframe that cannot be seen must not be in the way of the page beneath it.
    if (styles.opacity === "0" || (styles.opacity === "1" && !this.canRevealIframe())) {
      this.updateElementStyles(this.iframe, { ...styles, opacity: "0", pointerEvents: "none" });
      return;
    }

    this.updateElementStyles(
      this.iframe,
      styles.opacity === "1" ? { ...styles, visibility: "visible", pointerEvents: "auto" } : styles,
    );
  }

  /**
   * Closes the inline menu once the background context has determined that neither the
   * focused field nor the inline menu itself holds the focus any longer.
   */
  private handleDelayedAutofillInlineMenuClosure() {
    this.close();
    this.forceCloseInlineMenu();
  }

  /**
   * Handles updating the generated password in the inline menu iframe. Triggers
   * an aria alert if the user initiated the password regeneration.
   *
   * @param message - The message sent from the iframe
   */
  private handleUpdateGeneratedPassword = (message: AutofillInlineMenuIframeExtensionMessage) => {
    this.postMessageToIFrame(message);

    if (message.refreshPassword) {
      this.clearAriaAlert();
      this.createAriaAlertElement(true);
      this.announceAriaAlert(chrome.i18n.getMessage("passwordRegenerated"), 500, true);
    }
  };

  /**
   * Handles mutations to the iframe element. The ensures that the iframe
   * element's styles are not modified by a third party source.
   *
   * @param mutations - The mutations to the iframe element
   */
  private handleMutations = (mutations: MutationRecord[]) => {
    if (this.isTriggeringExcessiveMutationObserverIterations()) {
      return;
    }

    for (let index = 0; index < mutations.length; index++) {
      const mutation = mutations[index];
      if (mutation.type !== "attributes") {
        continue;
      }

      const element = mutation.target as HTMLElement;
      if (mutation.attributeName !== "style") {
        this.handleElementAttributeMutation(element);

        continue;
      }

      this.iframe.removeAttribute("style");
      this.updateElementStyles(this.iframe, this.iframeStyles);
    }
  };

  /**
   * Handles mutations to the iframe element's attributes. This ensures that
   * the iframe element's attributes are not modified by a third party source.
   *
   * @param element - The element to handle attribute mutations for
   */
  private handleElementAttributeMutation(element: HTMLElement) {
    const attributes = Array.from(element.attributes);
    for (let attributeIndex = 0; attributeIndex < attributes.length; attributeIndex++) {
      const attribute = attributes[attributeIndex];
      if (attribute.name === "style") {
        continue;
      }

      if (this.foreignMutationsCount >= 10) {
        this.forceCloseInlineMenu();
        break;
      }

      const defaultIframeAttribute = this.defaultIframeAttributes[attribute.name];
      if (!defaultIframeAttribute) {
        this.iframe.removeAttribute(attribute.name);
        this.foreignMutationsCount++;
        continue;
      }

      if (attribute.value === defaultIframeAttribute) {
        continue;
      }

      this.iframe.setAttribute(attribute.name, defaultIframeAttribute);
      this.foreignMutationsCount++;
    }
  }

  /**
   * Observes the iframe element for mutations to its style attribute.
   */
  private observeIframe() {
    this.iframeMutationObserver.observe(this.iframe, { attributes: true });
  }

  /**
   * Unobserves the iframe element for mutations to its style attribute.
   */
  private unobserveIframe() {
    this.iframeMutationObserver?.disconnect();
  }

  /**
   * Identifies if the mutation observer is triggering excessive iterations.
   * Will remove the autofill inline menu if any set mutation observer is
   * triggering excessive iterations.
   */
  private isTriggeringExcessiveMutationObserverIterations() {
    const resetCounters = () => {
      this.mutationObserverIterations = 0;
      this.foreignMutationsCount = 0;
    };

    if (this.mutationObserverIterationsResetTimeout) {
      clearTimeout(this.mutationObserverIterationsResetTimeout);
    }

    this.mutationObserverIterations++;
    this.mutationObserverIterationsResetTimeout = globalThis.setTimeout(
      () => resetCounters(),
      2000,
    );

    if (this.mutationObserverIterations > 20) {
      clearTimeout(this.mutationObserverIterationsResetTimeout);
      resetCounters();
      this.forceCloseInlineMenu();

      return true;
    }

    return false;
  }

  /**
   * Cleans up all event listeners, timeouts, and observers to prevent memory leaks.
   */
  destroy() {
    this.iframe?.removeEventListener(EVENTS.LOAD, this.handleIframeLoad);
    this.isOpen = false;
    this.clearPageReadyTimeout();
    this.clearAriaAlert();
    if (this.mutationObserverIterationsResetTimeout) {
      clearTimeout(this.mutationObserverIterationsResetTimeout);
      this.mutationObserverIterationsResetTimeout = null;
    }
    this.unobserveIframe();
    this.port?.onMessage.removeListener(this.handlePortMessage);
    this.port?.onDisconnect.removeListener(this.handlePortDisconnect);
    this.port?.disconnect();
    this.port = null;
  }
}
