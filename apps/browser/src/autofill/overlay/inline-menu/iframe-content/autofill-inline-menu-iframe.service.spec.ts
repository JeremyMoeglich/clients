import { mock } from "jest-mock-extended";

import { EVENTS } from "@bitwarden/common/autofill/constants";
import { ThemeTypes } from "@bitwarden/common/platform/enums";

import { AutofillOverlayPort } from "../../../enums/autofill-overlay.enum";
import { createPortSpyMock } from "../../../spec/autofill-mocks";
import {
  flushPromises,
  sendPortMessage,
  triggerPortOnDisconnectEvent,
} from "../../../spec/testing-utils";

import { AutofillInlineMenuIframeService } from "./autofill-inline-menu-iframe.service";

describe("AutofillInlineMenuIframeService", () => {
  let autofillInlineMenuIframeService: AutofillInlineMenuIframeService;
  let portSpy: chrome.runtime.Port;
  let shadowAppendSpy: jest.SpyInstance;
  let handlePortDisconnectSpy: jest.SpyInstance;
  let handlePortMessageSpy: jest.SpyInstance;
  let sendExtensionMessageSpy: jest.SpyInstance;

  beforeEach(() => {
    const shadow = document.createElement("div").attachShadow({ mode: "open" });
    autofillInlineMenuIframeService = new AutofillInlineMenuIframeService(
      shadow,
      AutofillOverlayPort.Button,
      { height: "0px" },
      "title",
      "ariaAlert",
    );
    shadowAppendSpy = jest.spyOn(shadow, "appendChild");
    handlePortDisconnectSpy = jest.spyOn(
      autofillInlineMenuIframeService as any,
      "handlePortDisconnect",
    );
    handlePortMessageSpy = jest.spyOn(autofillInlineMenuIframeService as any, "handlePortMessage");
    chrome.runtime.connect = jest.fn((connectInfo: chrome.runtime.ConnectInfo) =>
      createPortSpyMock(connectInfo.name),
    ) as unknown as typeof chrome.runtime.connect;
    sendExtensionMessageSpy = jest.spyOn(
      autofillInlineMenuIframeService as any,
      "sendExtensionMessage",
    );
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe("initMenuIframe", () => {
    it("sets up the iframe's attributes", () => {
      autofillInlineMenuIframeService.initMenuIframe();

      expect(autofillInlineMenuIframeService["iframe"]).toMatchSnapshot();
    });

    it("appends the iframe to the shadowDom", () => {
      jest.spyOn(autofillInlineMenuIframeService["shadow"], "appendChild");

      autofillInlineMenuIframeService.initMenuIframe();

      expect(autofillInlineMenuIframeService["shadow"].appendChild).toHaveBeenCalledWith(
        autofillInlineMenuIframeService["iframe"],
      );
    });

    it("creates an aria alert element if the ariaAlert param is passed to AutofillInlineMenuIframeService", () => {
      jest.spyOn(autofillInlineMenuIframeService as any, "createAriaAlertElement");

      autofillInlineMenuIframeService.initMenuIframe();

      expect(autofillInlineMenuIframeService["createAriaAlertElement"]).toHaveBeenCalled();
      expect(autofillInlineMenuIframeService["ariaAlertElement"]).toBeDefined();
      expect(autofillInlineMenuIframeService["ariaAlertElement"].getAttribute("role")).toBe(
        "alert",
      );
      expect(autofillInlineMenuIframeService["ariaAlertElement"].getAttribute("aria-live")).toBe(
        "polite",
      );
      expect(autofillInlineMenuIframeService["ariaAlertElement"].getAttribute("aria-atomic")).toBe(
        "true",
      );
    });

    it("does not create an aria alert element if the ariaAlert param is not passed to AutofillInlineMenuIframeService", () => {
      const shadowWithoutAlert = document.createElement("div").attachShadow({ mode: "open" });
      const serviceWithoutAlert = new AutofillInlineMenuIframeService(
        shadowWithoutAlert,
        AutofillOverlayPort.Button,
        { height: "0px" },
        "title",
      );
      jest.spyOn(serviceWithoutAlert as any, "createAriaAlertElement");

      serviceWithoutAlert.initMenuIframe();

      expect(serviceWithoutAlert["createAriaAlertElement"]).not.toHaveBeenCalled();
      expect(serviceWithoutAlert["ariaAlertElement"]).toBeUndefined();
    });

    describe("on load of the iframe source", () => {
      beforeEach(() => {
        autofillInlineMenuIframeService.initMenuIframe();
      });

      it("sets up and connects the port message listener to the extension background", () => {
        jest.spyOn(globalThis, "addEventListener");

        autofillInlineMenuIframeService.open();

        autofillInlineMenuIframeService["iframe"].dispatchEvent(new Event(EVENTS.LOAD));
        portSpy = autofillInlineMenuIframeService["port"];

        expect(chrome.runtime.connect).toHaveBeenCalledWith({ name: AutofillOverlayPort.Button });
        expect(portSpy.onDisconnect.addListener).toHaveBeenCalledWith(handlePortDisconnectSpy);
        expect(portSpy.onMessage.addListener).toHaveBeenCalledWith(handlePortMessageSpy);
      });

      it("skips announcing the aria alert if the aria alert element is not populated", () => {
        autofillInlineMenuIframeService["ariaAlertElement"] = undefined;

        autofillInlineMenuIframeService.open();

        autofillInlineMenuIframeService["iframe"].dispatchEvent(new Event(EVENTS.LOAD));

        expect(autofillInlineMenuIframeService["ariaAlertTimeout"]).toBeNull();
      });

      it("does not connect to the extension background for as long as the inline menu is closed", () => {
        autofillInlineMenuIframeService["iframe"].dispatchEvent(new Event(EVENTS.LOAD));

        expect(chrome.runtime.connect).not.toHaveBeenCalled();
        expect(autofillInlineMenuIframeService["port"]).toBeNull();
      });

      it("announces the aria alert if the aria alert element is populated", async () => {
        jest.useFakeTimers();
        jest.spyOn(globalThis, "setTimeout");
        sendExtensionMessageSpy.mockResolvedValue(true);
        autofillInlineMenuIframeService["ariaAlertElement"] = document.createElement("div");
        autofillInlineMenuIframeService["ariaAlertTimeout"] = setTimeout(jest.fn(), 2000);

        autofillInlineMenuIframeService.open();

        autofillInlineMenuIframeService["iframe"].dispatchEvent(new Event(EVENTS.LOAD));

        expect(globalThis.setTimeout).toHaveBeenCalled();
        jest.advanceTimersByTime(2000);
        await flushPromises();

        expect(shadowAppendSpy).toHaveBeenCalledWith(
          autofillInlineMenuIframeService["ariaAlertElement"],
        );
      });
    });
  });

  describe("event listeners", () => {
    beforeEach(() => {
      autofillInlineMenuIframeService.initMenuIframe();
      autofillInlineMenuIframeService.open();
      autofillInlineMenuIframeService["iframe"].dispatchEvent(new Event(EVENTS.LOAD));
      Object.defineProperty(autofillInlineMenuIframeService["iframe"], "contentWindow", {
        value: {
          postMessage: jest.fn(),
        },
        writable: true,
      });
      jest.spyOn(autofillInlineMenuIframeService["iframe"].contentWindow, "postMessage");
      portSpy = autofillInlineMenuIframeService["port"];
    });

    describe("handlePortDisconnect", () => {
      it("ignores ports that do not have the correct port name", () => {
        portSpy.name = "wrong-port-name";
        triggerPortOnDisconnectEvent(portSpy);

        expect(autofillInlineMenuIframeService["port"]).not.toBeNull();
      });

      it("resets the iframe element's opacity, height, and display styles", () => {
        triggerPortOnDisconnectEvent(portSpy);

        expect(autofillInlineMenuIframeService["iframe"].style.opacity).toBe("0");
        expect(autofillInlineMenuIframeService["iframe"].style.height).toBe("0px");
        expect(autofillInlineMenuIframeService["iframe"].style.display).toBe("block");
      });

      it("removes the port's onMessage listener", () => {
        triggerPortOnDisconnectEvent(portSpy);

        expect(portSpy.onMessage.removeListener).toHaveBeenCalledWith(handlePortMessageSpy);
      });

      it("removes the port's onDisconnect listener", () => {
        triggerPortOnDisconnectEvent(portSpy);

        expect(portSpy.onDisconnect.removeListener).toHaveBeenCalledWith(handlePortDisconnectSpy);
      });

      it("disconnects the port", () => {
        triggerPortOnDisconnectEvent(portSpy);

        expect(portSpy.disconnect).toHaveBeenCalled();
        expect(autofillInlineMenuIframeService["port"]).toBeNull();
      });
    });

    describe("handlePortMessage", () => {
      it("ignores port messages that do not correlate to the correct port name", () => {
        portSpy.name = "wrong-port-name";
        sendPortMessage(portSpy, {});

        expect(
          autofillInlineMenuIframeService["iframe"].contentWindow.postMessage,
        ).not.toHaveBeenCalled();
      });

      it("passes on the message to the iframe if the message is not registered with the message handlers", () => {
        const message = { command: "unregisteredMessage" };

        sendPortMessage(portSpy, message);

        expect(
          autofillInlineMenuIframeService["iframe"].contentWindow.postMessage,
        ).toHaveBeenCalledWith(message, autofillInlineMenuIframeService["extensionOrigin"]);
      });

      it("handles port messages that are registered with the message handlers and does not pass the message on to the iframe", () => {
        jest.spyOn(autofillInlineMenuIframeService as any, "updateIframePosition");

        sendPortMessage(portSpy, { command: "updateAutofillInlineMenuPosition" });

        expect(
          autofillInlineMenuIframeService["iframe"].contentWindow?.postMessage,
        ).not.toHaveBeenCalled();
      });

      describe("initializing the inline menu button", () => {
        it("sets the port key and posts the message to the inline menu page iframe", () => {
          const portKey = "portKey";
          const message = {
            command: "initAutofillInlineMenuButton",
            portKey,
          };

          sendPortMessage(portSpy, message);

          expect(autofillInlineMenuIframeService["portKey"]).toBe(portKey);
          expect(
            autofillInlineMenuIframeService["iframe"].contentWindow?.postMessage,
          ).toHaveBeenCalledWith(message, autofillInlineMenuIframeService["extensionOrigin"]);
        });
      });

      describe("initializing the inline menu list", () => {
        let updateElementStylesSpy: jest.SpyInstance;

        beforeEach(() => {
          updateElementStylesSpy = jest.spyOn(
            autofillInlineMenuIframeService as any,
            "updateElementStyles",
          );
        });

        it("passes the message on to the iframe element", () => {
          const message = {
            command: "initAutofillInlineMenuList",
            theme: ThemeTypes.Light,
          };

          sendPortMessage(portSpy, message);

          expect(updateElementStylesSpy).not.toHaveBeenCalled();
          expect(
            autofillInlineMenuIframeService["iframe"].contentWindow?.postMessage,
          ).toHaveBeenCalledWith(message, autofillInlineMenuIframeService["extensionOrigin"]);
        });

        it("sets a light theme based on the user's system preferences", () => {
          window.matchMedia = jest.fn(() => mock<MediaQueryList>({ matches: false }));
          const message = {
            command: "initAutofillInlineMenuList",
            theme: ThemeTypes.System,
          };

          sendPortMessage(portSpy, message);

          expect(window.matchMedia).toHaveBeenCalledWith("(prefers-color-scheme: dark)");
          expect(
            autofillInlineMenuIframeService["iframe"].contentWindow?.postMessage,
          ).toHaveBeenCalledWith(
            {
              command: "initAutofillInlineMenuList",
              theme: ThemeTypes.Light,
            },
            autofillInlineMenuIframeService["extensionOrigin"],
          );
        });

        it("sets a dark theme based on the user's system preferences", () => {
          window.matchMedia = jest.fn(() => mock<MediaQueryList>({ matches: true }));
          const message = {
            command: "initAutofillInlineMenuList",
            theme: ThemeTypes.System,
          };

          sendPortMessage(portSpy, message);

          expect(window.matchMedia).toHaveBeenCalledWith("(prefers-color-scheme: dark)");
          expect(
            autofillInlineMenuIframeService["iframe"].contentWindow?.postMessage,
          ).toHaveBeenCalledWith(
            {
              command: "initAutofillInlineMenuList",
              theme: ThemeTypes.Dark,
            },
            autofillInlineMenuIframeService["extensionOrigin"],
          );
        });

        it("updates the border to match the `dark` theme", () => {
          const message = {
            command: "initAutofillInlineMenuList",
            theme: ThemeTypes.Dark,
          };

          sendPortMessage(portSpy, message);

          expect(updateElementStylesSpy).toHaveBeenCalledWith(
            autofillInlineMenuIframeService["iframe"],
            {
              borderColor: "rgb(63, 68, 79)",
            },
          );
        });
      });

      describe("updating the iframe's position", () => {
        beforeEach(() => {
          jest.spyOn(globalThis.document, "hasFocus").mockReturnValue(true);
        });

        it("ignores updating the iframe position if the document does not have focus", () => {
          jest.spyOn(autofillInlineMenuIframeService as any, "updateElementStyles");
          jest.spyOn(globalThis.document, "hasFocus").mockReturnValue(false);

          sendPortMessage(portSpy, {
            command: "updateAutofillInlineMenuPosition",
            styles: { top: 100, left: 100 },
          });

          expect(autofillInlineMenuIframeService["updateElementStyles"]).not.toHaveBeenCalled();
        });

        it("updates the iframe position if the document has focus", () => {
          const styles = { top: "100px", left: "100px" };

          sendPortMessage(portSpy, {
            command: "updateAutofillInlineMenuPosition",
            styles,
          });

          expect(autofillInlineMenuIframeService["iframe"].style.top).toBe(styles.top);
          expect(autofillInlineMenuIframeService["iframe"].style.left).toBe(styles.left);
        });

        it("announces the opening of the iframe using an aria alert", async () => {
          jest.useFakeTimers();
          sendExtensionMessageSpy.mockResolvedValue(true);
          const styles = { top: "100px", left: "100px" };

          sendPortMessage(portSpy, {
            command: "updateAutofillInlineMenuPosition",
            styles,
          });
          jest.advanceTimersByTime(2000);
          await flushPromises();

          expect(shadowAppendSpy).toHaveBeenCalledWith(
            autofillInlineMenuIframeService["ariaAlertElement"],
          );
        });

        it("reveals the iframe as soon as it is positioned, without a transition", () => {
          sendPortMessage(portSpy, {
            command: "updateAutofillInlineMenuPosition",
            styles: { top: "100px", left: "100px" },
          });

          expect(autofillInlineMenuIframeService["iframe"].style.opacity).toBe("1");
          expect(autofillInlineMenuIframeService["iframe"].style.transition).toContain("none");
          expect(autofillInlineMenuIframeService["iframe"].style.pointerEvents).toBe("auto");
        });

        it("closes the inline menu when iframe is outside the viewport (bottom)", () => {
          const viewportHeight = 800;
          jest.spyOn(globalThis.document, "hasFocus").mockReturnValue(true);
          jest
            .spyOn(autofillInlineMenuIframeService["iframe"], "getBoundingClientRect")
            .mockReturnValue({
              top: 0,
              left: 0,
              right: 100,
              bottom: viewportHeight + 1,
              height: 98,
              width: 262,
            } as DOMRect);
          Object.defineProperty(globalThis.window, "innerHeight", {
            value: viewportHeight,
            writable: true,
            configurable: true,
          });
          Object.defineProperty(globalThis.window, "innerWidth", {
            value: 1200,
            writable: true,
            configurable: true,
          });

          sendPortMessage(portSpy, {
            command: "updateAutofillInlineMenuPosition",
            styles: {},
          });

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith("closeAutofillInlineMenu", {
            forceCloseInlineMenu: true,
          });
        });

        it("closes the inline menu when iframe is outside the viewport (right)", () => {
          const viewportWidth = 1200;
          jest.spyOn(globalThis.document, "hasFocus").mockReturnValue(true);
          jest
            .spyOn(autofillInlineMenuIframeService["iframe"], "getBoundingClientRect")
            .mockReturnValue({
              top: 0,
              left: 0,
              right: viewportWidth + 1,
              bottom: 100,
              height: 98,
              width: 262,
            } as DOMRect);
          Object.defineProperty(globalThis.window, "innerHeight", {
            value: 800,
            writable: true,
            configurable: true,
          });
          Object.defineProperty(globalThis.window, "innerWidth", {
            value: viewportWidth,
            writable: true,
            configurable: true,
          });

          sendPortMessage(portSpy, {
            command: "updateAutofillInlineMenuPosition",
            styles: {},
          });

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith("closeAutofillInlineMenu", {
            forceCloseInlineMenu: true,
          });
        });

        it("closes the inline menu when iframe is outside the viewport (left)", () => {
          jest.spyOn(globalThis.document, "hasFocus").mockReturnValue(true);
          jest
            .spyOn(autofillInlineMenuIframeService["iframe"], "getBoundingClientRect")
            .mockReturnValue({
              top: 0,
              left: -1,
              right: 0,
              bottom: 100,
              height: 98,
              width: 262,
            } as DOMRect);
          Object.defineProperty(globalThis.window, "innerHeight", {
            value: 800,
            writable: true,
            configurable: true,
          });
          Object.defineProperty(globalThis.window, "innerWidth", {
            value: 1200,
            writable: true,
            configurable: true,
          });

          sendPortMessage(portSpy, {
            command: "updateAutofillInlineMenuPosition",
            styles: {},
          });

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith("closeAutofillInlineMenu", {
            forceCloseInlineMenu: true,
          });
        });

        it("closes the inline menu when iframe is outside the viewport (top)", () => {
          jest.spyOn(globalThis.document, "hasFocus").mockReturnValue(true);
          jest
            .spyOn(autofillInlineMenuIframeService["iframe"], "getBoundingClientRect")
            .mockReturnValue({
              top: -1,
              left: 0,
              right: 100,
              bottom: 0,
              height: 98,
              width: 262,
            } as DOMRect);
          Object.defineProperty(globalThis.window, "innerHeight", {
            value: 800,
            writable: true,
            configurable: true,
          });
          Object.defineProperty(globalThis.window, "innerWidth", {
            value: 1200,
            writable: true,
            configurable: true,
          });

          sendPortMessage(portSpy, {
            command: "updateAutofillInlineMenuPosition",
            styles: {},
          });

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith("closeAutofillInlineMenu", {
            forceCloseInlineMenu: true,
          });
        });

        it("allows iframe (do not close) when it has no dimensions", () => {
          jest.spyOn(globalThis.document, "hasFocus").mockReturnValue(true);
          jest
            .spyOn(autofillInlineMenuIframeService["iframe"], "getBoundingClientRect")
            .mockReturnValue({
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              height: 0,
              width: 0,
            } as DOMRect);

          Object.defineProperty(globalThis.window, "innerHeight", {
            value: 800,
            writable: true,
            configurable: true,
          });

          Object.defineProperty(globalThis.window, "innerWidth", {
            value: 1200,
            writable: true,
            configurable: true,
          });

          sendPortMessage(portSpy, {
            command: "updateAutofillInlineMenuPosition",
            styles: {},
          });

          expect(sendExtensionMessageSpy).not.toHaveBeenCalledWith("closeAutofillInlineMenu", {
            forceCloseInlineMenu: true,
          });
        });

        it("uses visualViewport when available", () => {
          jest.spyOn(globalThis.document, "hasFocus").mockReturnValue(true);
          jest
            .spyOn(autofillInlineMenuIframeService["iframe"], "getBoundingClientRect")
            .mockReturnValue({
              top: 0,
              left: 0,
              right: 100,
              bottom: 700,
              height: 98,
              width: 262,
            } as DOMRect);

          Object.defineProperty(globalThis.window, "visualViewport", {
            value: {
              height: 600,
              width: 1200,
            } as VisualViewport,
            writable: true,
            configurable: true,
          });

          Object.defineProperty(globalThis.window, "innerHeight", {
            value: 800,
            writable: true,
            configurable: true,
          });

          Object.defineProperty(globalThis.window, "innerWidth", {
            value: 1200,
            writable: true,
            configurable: true,
          });

          sendPortMessage(portSpy, {
            command: "updateAutofillInlineMenuPosition",
            styles: {},
          });

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith("closeAutofillInlineMenu", {
            forceCloseInlineMenu: true,
          });
        });
      });

      it("updates the visibility of the iframe", () => {
        sendPortMessage(portSpy, {
          command: "toggleAutofillInlineMenuHidden",
          styles: { display: "none" },
        });

        expect(autofillInlineMenuIframeService["iframe"].style.display).toBe("none");
      });

      it("updates the button based on the web page's color scheme", () => {
        sendPortMessage(portSpy, {
          command: "updateAutofillInlineMenuColorScheme",
        });

        expect(
          autofillInlineMenuIframeService["iframe"].contentWindow?.postMessage,
        ).toHaveBeenCalledWith(
          {
            command: "updateAutofillInlineMenuColorScheme",
            colorScheme: "normal",
          },
          autofillInlineMenuIframeService["extensionOrigin"],
        );
      });

      it("makes an iframe that was hidden transparently unable to intercept the page", () => {
        sendPortMessage(portSpy, {
          command: "toggleAutofillInlineMenuHidden",
          styles: { display: "block", opacity: "0" },
        });

        expect(autofillInlineMenuIframeService["iframe"].style.opacity).toBe("0");
        expect(autofillInlineMenuIframeService["iframe"].style.pointerEvents).toBe("none");
      });

      it("closes the inline menu at once when the background triggers its closure", () => {
        autofillInlineMenuIframeService["port"] = portSpy;

        sendPortMessage(portSpy, { command: "triggerDelayedAutofillInlineMenuClosure" });

        expect(portSpy.disconnect).toHaveBeenCalled();
        expect(autofillInlineMenuIframeService["port"]).toBeNull();
        expect(sendExtensionMessageSpy).toHaveBeenCalledWith("closeAutofillInlineMenu", {
          forceCloseInlineMenu: true,
        });
      });

      it("reveals the inline menu immediately when asked to by the background", () => {
        sendPortMessage(portSpy, {
          command: "toggleAutofillInlineMenuHidden",
          styles: { display: "block", opacity: "0" },
        });

        sendPortMessage(portSpy, { command: "fadeInAutofillInlineMenuIframe" });

        expect(autofillInlineMenuIframeService["iframe"].style.display).toBe("block");
        expect(autofillInlineMenuIframeService["iframe"].style.opacity).toBe("1");
        expect(autofillInlineMenuIframeService["iframe"].style.pointerEvents).toBe("auto");
        expect(autofillInlineMenuIframeService["iframe"].style.transition).toContain("none");
      });

      it("triggers an aria alert when the password in regenerated", () => {
        jest.spyOn(autofillInlineMenuIframeService as any, "createAriaAlertElement");

        sendPortMessage(portSpy, {
          command: "updateAutofillInlineMenuGeneratedPassword",
          refreshPassword: true,
        });

        expect(autofillInlineMenuIframeService["createAriaAlertElement"]).toHaveBeenCalledWith(
          true,
        );
      });
    });
  });

  describe("placing the inline menu list", () => {
    let listIframeService: AutofillInlineMenuIframeService;
    let listPortSpy: chrome.runtime.Port;
    const anchor = { top: 100, bottom: 140, left: 200, right: 560 };
    const position = { top: "144px", left: "200px" };

    const setViewportSize = (width: number, height: number) => {
      Object.defineProperty(globalThis.window, "visualViewport", {
        value: undefined,
        writable: true,
        configurable: true,
      });
      Object.defineProperty(globalThis.window, "innerWidth", {
        value: width,
        writable: true,
        configurable: true,
      });
      Object.defineProperty(globalThis.window, "innerHeight", {
        value: height,
        writable: true,
        configurable: true,
      });
    };

    beforeEach(() => {
      const shadow = document.createElement("div").attachShadow({ mode: "open" });
      listIframeService = new AutofillInlineMenuIframeService(
        shadow,
        AutofillOverlayPort.List,
        { width: "0px", height: "0px" },
        "title",
      );
      listIframeService.initMenuIframe();
      listIframeService.open();
      listIframeService["iframe"].dispatchEvent(new Event(EVENTS.LOAD));
      listPortSpy = listIframeService["port"];
      sendExtensionMessageSpy = jest.spyOn(listIframeService as any, "sendExtensionMessage");
      jest.spyOn(globalThis.document, "hasFocus").mockReturnValue(true);
      setViewportSize(1200, 800);
    });

    it("keeps the list out of sight until it has reported the size of its content", () => {
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: position,
        anchor,
      });

      expect(listIframeService["iframe"].style.opacity).toBe("0");
      expect(listIframeService["iframe"].style.pointerEvents).toBe("none");
    });

    it("keeps the list out of sight until it has been placed against the field", () => {
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: { width: "240px", height: "72px" },
      });

      expect(listIframeService["iframe"].style.opacity).toBe("0");
    });

    it("shows the list below the field at the size of its content, lined up with its far edge", () => {
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: position,
        anchor,
      });
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: { width: "240px", height: "72px" },
      });

      const { style } = listIframeService["iframe"];
      expect(style.top).toBe("144px");
      // 560 (right edge of the field) - 240 (content) - 2 (border)
      expect(style.left).toBe("318px");
      expect(style.width).toBe("240px");
      expect(style.height).toBe("72px");
      expect(style.opacity).toBe("1");
      expect(style.pointerEvents).toBe("auto");
    });

    it("starts a list that is wider than the field at the leading edge of the field", () => {
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: position,
        anchor: { ...anchor, right: 360 },
      });
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: { width: "240px", height: "72px" },
      });

      expect(listIframeService["iframe"].style.left).toBe("200px");
    });

    it("lines the list up with the left edge of the field on a right to left page", () => {
      jest
        .spyOn(globalThis, "getComputedStyle")
        .mockReturnValue({ direction: "rtl" } as CSSStyleDeclaration);

      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: position,
        anchor,
      });
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: { width: "240px", height: "72px" },
      });

      expect(listIframeService["iframe"].style.left).toBe("200px");
    });

    it("falls back to the position it was given when the bounds of the field are unknown", () => {
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: position,
      });
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: { width: "240px", height: "72px" },
      });

      expect(listIframeService["iframe"].style.left).toBe("200px");
    });

    it("exposes the bounds that the iframe takes up within the page", () => {
      const rect = { top: 144, left: 318, width: 242, height: 74 } as DOMRect;
      jest.spyOn(listIframeService["iframe"], "getBoundingClientRect").mockReturnValue(rect);

      expect(listIframeService.getIframeRect()).toBe(rect);
    });

    it("moves the list above the field when there is no room left below it", () => {
      setViewportSize(1200, 200);

      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: position,
        anchor,
      });
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: { width: "240px", height: "72px" },
      });

      // 100 (top of the field) - 4 (gap) - 72 (content) - 2 (border)
      expect(listIframeService["iframe"].style.top).toBe("22px");
    });

    it("leaves the list below the field when it fits neither below nor above it", () => {
      setViewportSize(1200, 200);

      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: position,
        anchor,
      });
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: { width: "240px", height: "120px" },
      });

      expect(listIframeService["iframe"].style.top).toBe("144px");
    });

    it("keeps the list within the horizontal bounds of the viewport", () => {
      setViewportSize(400, 800);

      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: position,
        anchor,
      });
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: { width: "240px", height: "72px" },
      });

      // 400 (viewport) - 240 (content) - 2 (border) - 4 (margin)
      expect(listIframeService["iframe"].style.left).toBe("154px");
    });

    it("hides the list again once it has nothing left to show", () => {
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: position,
        anchor,
      });
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: { width: "240px", height: "72px" },
      });

      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: { width: "240px", height: "0px" },
      });

      expect(listIframeService["iframe"].style.opacity).toBe("0");
      expect(listIframeService["iframe"].style.pointerEvents).toBe("none");
      expect(sendExtensionMessageSpy).not.toHaveBeenCalledWith("closeAutofillInlineMenu", {
        forceCloseInlineMenu: true,
      });
    });

    it("does not reveal a list that has nothing to show when the inline menu is unhidden", () => {
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: position,
        anchor,
      });

      sendPortMessage(listPortSpy, {
        command: "toggleAutofillInlineMenuHidden",
        styles: { display: "block", opacity: "1" },
      });
      sendPortMessage(listPortSpy, { command: "fadeInAutofillInlineMenuIframe" });

      expect(listIframeService["iframe"].style.opacity).toBe("0");
      expect(listIframeService["iframe"].style.pointerEvents).toBe("none");
    });

    it("takes the list out of sight when the background triggers its closure", () => {
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: position,
        anchor,
      });
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: { width: "240px", height: "72px" },
      });

      sendPortMessage(listPortSpy, { command: "triggerDelayedAutofillInlineMenuClosure" });

      expect(listIframeService["iframe"].style.opacity).toBe("0");
      expect(listIframeService["iframe"].style.pointerEvents).toBe("none");
      expect(listIframeService["listSize"]).toEqual({ width: 0, height: 0 });
    });

    it("starts out of sight again each time the iframe is attached and loads", () => {
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: position,
        anchor,
      });
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: { width: "240px", height: "72px" },
      });

      listIframeService.open();

      listIframeService["iframe"].dispatchEvent(new Event(EVENTS.LOAD));

      expect(listIframeService["iframe"].style.opacity).toBe("0");
      expect(listIframeService["listPosition"]).toBeNull();
    });

    it("keeps the list out of sight when the field it is placed against has no bounds", () => {
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: { width: "240px", height: "72px" },
      });

      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: { top: "4px", left: "0px" },
        anchor: { top: 0, bottom: 0, left: 0, right: 0 },
      });

      expect(listIframeService["iframe"].style.opacity).toBe("0");
      expect(listIframeService["iframe"].style.pointerEvents).toBe("none");
      expect(listIframeService["listPosition"]).toBeNull();
    });

    it("takes a list that is showing out of sight when its field loses its bounds", () => {
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: position,
        anchor,
      });
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: { width: "240px", height: "72px" },
      });
      expect(listIframeService["iframe"].style.opacity).toBe("1");

      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: { top: "4px", left: "0px" },
        anchor: { top: 0, bottom: 0, left: 0, right: 0 },
      });

      expect(listIframeService["iframe"].style.opacity).toBe("0");
      expect(listIframeService["iframe"].style.pointerEvents).toBe("none");
    });

    it("forgets the size of the list once its port disconnects", () => {
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: position,
        anchor,
      });
      sendPortMessage(listPortSpy, {
        command: "updateAutofillInlineMenuPosition",
        styles: { width: "240px", height: "72px" },
      });

      triggerPortOnDisconnectEvent(listPortSpy);

      expect(listIframeService["iframe"].style.opacity).toBe("0");
      expect(listIframeService["iframe"].style.height).toBe("0px");
      expect(listIframeService["listSize"]).toEqual({ width: 0, height: 0 });
    });
  });

  describe("staying in the page between the times the inline menu is shown", () => {
    let iframeWindow: { postMessage: jest.Mock };

    // Stands in for the iframe having loaded within a page, which gives it a window.
    const loadIframe = (service: AutofillInlineMenuIframeService) => {
      iframeWindow = { postMessage: jest.fn() };
      Object.defineProperty(service["iframe"], "contentWindow", {
        value: iframeWindow,
        writable: true,
        configurable: true,
      });
      service["iframe"].dispatchEvent(new Event(EVENTS.LOAD));
    };

    beforeEach(() => {
      jest.useFakeTimers();
      jest.spyOn(globalThis.document, "hasFocus").mockReturnValue(true);
      autofillInlineMenuIframeService.initMenuIframe();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it("tells the container which page to load ahead of the inline menu opening", () => {
      expect(autofillInlineMenuIframeService["iframe"].getAttribute("src")).toMatch(
        /overlay\/menu\.html#button$/,
      );
    });

    it("takes up no room and cannot be interacted with before it is first placed", () => {
      const { style } = autofillInlineMenuIframeService["iframe"];

      expect(style.width).toBe("0px");
      expect(style.height).toBe("0px");
      expect(style.visibility).toBe("hidden");
      expect(style.opacity).toBe("0");
      expect(style.pointerEvents).toBe("none");
    });

    it("connects right away when it is opened after its iframe has loaded", () => {
      loadIframe(autofillInlineMenuIframeService);
      expect(chrome.runtime.connect).not.toHaveBeenCalled();

      autofillInlineMenuIframeService.open();

      expect(chrome.runtime.connect).toHaveBeenCalledWith({ name: AutofillOverlayPort.Button });
      expect(autofillInlineMenuIframeService.getIsOpen()).toBe(true);
    });

    it("connects once its iframe has loaded when it is opened ahead of that", () => {
      autofillInlineMenuIframeService.open();
      expect(chrome.runtime.connect).not.toHaveBeenCalled();

      loadIframe(autofillInlineMenuIframeService);

      expect(chrome.runtime.connect).toHaveBeenCalledTimes(1);
    });

    it("does not connect a second time when it is opened while already open", () => {
      loadIframe(autofillInlineMenuIframeService);
      autofillInlineMenuIframeService.open();

      autofillInlineMenuIframeService.open();

      expect(chrome.runtime.connect).toHaveBeenCalledTimes(1);
    });

    it("connects anew when the page attaches the iframe elsewhere and it loads again", () => {
      loadIframe(autofillInlineMenuIframeService);
      autofillInlineMenuIframeService.open();
      const firstPort = autofillInlineMenuIframeService["port"];

      loadIframe(autofillInlineMenuIframeService);

      expect(firstPort.disconnect).toHaveBeenCalled();
      expect(chrome.runtime.connect).toHaveBeenCalledTimes(2);
      expect(autofillInlineMenuIframeService["port"]).not.toBe(firstPort);
    });

    it("hides the iframe, resets its page and disconnects when it is closed", () => {
      loadIframe(autofillInlineMenuIframeService);
      autofillInlineMenuIframeService.open();
      const port = autofillInlineMenuIframeService["port"];
      sendPortMessage(port, { command: "initAutofillInlineMenuButton", portKey: "portKey" });
      sendPortMessage(port, {
        command: "updateAutofillInlineMenuPosition",
        styles: { top: "10px", left: "20px", width: "20px", height: "20px" },
      });
      expect(autofillInlineMenuIframeService["iframe"].style.visibility).toBe("visible");

      autofillInlineMenuIframeService.close();

      expect(iframeWindow.postMessage).toHaveBeenLastCalledWith(
        { portKey: "portKey", command: "resetAutofillInlineMenuPage" },
        autofillInlineMenuIframeService["extensionOrigin"],
      );
      expect(port.disconnect).toHaveBeenCalled();
      expect(autofillInlineMenuIframeService["port"]).toBeNull();
      expect(autofillInlineMenuIframeService.getIsOpen()).toBe(false);
      const { style } = autofillInlineMenuIframeService["iframe"];
      expect(style.visibility).toBe("hidden");
      expect(style.opacity).toBe("0");
      expect(style.height).toBe("0px");
      expect(style.pointerEvents).toBe("none");
      expect(autofillInlineMenuIframeService["iframe"].isConnected).toBe(
        autofillInlineMenuIframeService["shadow"].isConnected,
      );
    });

    it("opens again after having been closed, without loading its iframe anew", () => {
      loadIframe(autofillInlineMenuIframeService);
      autofillInlineMenuIframeService.open();
      const iframe = autofillInlineMenuIframeService["iframe"];
      autofillInlineMenuIframeService.close();

      autofillInlineMenuIframeService.open();

      expect(chrome.runtime.connect).toHaveBeenCalledTimes(2);
      expect(autofillInlineMenuIframeService["iframe"]).toBe(iframe);
    });

    it("closes when the extension background lets go of the connection", () => {
      loadIframe(autofillInlineMenuIframeService);
      autofillInlineMenuIframeService.open();
      const port = autofillInlineMenuIframeService["port"];
      sendPortMessage(port, { command: "initAutofillInlineMenuButton", portKey: "portKey" });

      triggerPortOnDisconnectEvent(port);

      expect(autofillInlineMenuIframeService.getIsOpen()).toBe(false);
      expect(autofillInlineMenuIframeService["port"]).toBeNull();
      expect(iframeWindow.postMessage).toHaveBeenLastCalledWith(
        { portKey: "portKey", command: "resetAutofillInlineMenuPage" },
        autofillInlineMenuIframeService["extensionOrigin"],
      );
    });

    it("is not taken down by the disconnect of a connection that it already replaced", () => {
      loadIframe(autofillInlineMenuIframeService);
      autofillInlineMenuIframeService.open();
      const firstPort = autofillInlineMenuIframeService["port"];
      autofillInlineMenuIframeService.close();
      autofillInlineMenuIframeService.open();

      autofillInlineMenuIframeService["handlePortDisconnect"](firstPort);

      expect(autofillInlineMenuIframeService.getIsOpen()).toBe(true);
      expect(autofillInlineMenuIframeService["port"]).not.toBeNull();
    });

    it("loads its iframe anew when the page within it fails to report in", () => {
      loadIframe(autofillInlineMenuIframeService);
      autofillInlineMenuIframeService.open();
      const staleIframe = autofillInlineMenuIframeService["iframe"];
      const stalePort = autofillInlineMenuIframeService["port"];

      jest.advanceTimersByTime(1200);

      const iframe = autofillInlineMenuIframeService["iframe"];
      expect(iframe).not.toBe(staleIframe);
      expect(staleIframe.isConnected).toBe(false);
      expect(iframe.parentNode).toBe(autofillInlineMenuIframeService["shadow"]);
      expect(iframe.style.visibility).toBe("hidden");
      expect(stalePort.disconnect).toHaveBeenCalled();
      expect(autofillInlineMenuIframeService.getIsOpen()).toBe(true);

      loadIframe(autofillInlineMenuIframeService);

      expect(chrome.runtime.connect).toHaveBeenCalledTimes(2);
    });

    it("loads its iframe anew when it is opened and the iframe never finishes loading", () => {
      autofillInlineMenuIframeService.open();
      const staleIframe = autofillInlineMenuIframeService["iframe"];

      jest.advanceTimersByTime(1200);

      expect(autofillInlineMenuIframeService["iframe"]).not.toBe(staleIframe);
    });

    it("leaves its iframe alone once the page within it has reported in", () => {
      loadIframe(autofillInlineMenuIframeService);
      autofillInlineMenuIframeService.open();
      const iframe = autofillInlineMenuIframeService["iframe"];
      const port = autofillInlineMenuIframeService["port"];

      sendPortMessage(port, { command: "autofillInlineMenuPageReady" });
      jest.advanceTimersByTime(5000);

      expect(autofillInlineMenuIframeService["iframe"]).toBe(iframe);
      expect(iframeWindow.postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ command: "autofillInlineMenuPageReady" }),
        expect.anything(),
      );
    });

    it("gives up on loading its iframe anew after having done so once", () => {
      loadIframe(autofillInlineMenuIframeService);
      autofillInlineMenuIframeService.open();
      jest.advanceTimersByTime(1200);
      loadIframe(autofillInlineMenuIframeService);
      const iframe = autofillInlineMenuIframeService["iframe"];

      jest.advanceTimersByTime(5000);

      expect(autofillInlineMenuIframeService["iframe"]).toBe(iframe);
    });

    it("does not load its iframe anew once it has been closed", () => {
      loadIframe(autofillInlineMenuIframeService);
      autofillInlineMenuIframeService.open();
      const iframe = autofillInlineMenuIframeService["iframe"];
      autofillInlineMenuIframeService.close();

      jest.advanceTimersByTime(5000);

      expect(autofillInlineMenuIframeService["iframe"]).toBe(iframe);
    });

    it("only takes a connection for stale once the background has had time to learn of it", () => {
      loadIframe(autofillInlineMenuIframeService);
      expect(autofillInlineMenuIframeService.hasStaleConnection()).toBe(false);

      autofillInlineMenuIframeService.open();
      expect(autofillInlineMenuIframeService.hasStaleConnection()).toBe(false);

      jest.advanceTimersByTime(501);
      expect(autofillInlineMenuIframeService.hasStaleConnection()).toBe(true);
    });
  });

  describe("mutation observer", () => {
    beforeEach(() => {
      autofillInlineMenuIframeService.initMenuIframe();
      autofillInlineMenuIframeService.open();
      autofillInlineMenuIframeService["iframe"].dispatchEvent(new Event(EVENTS.LOAD));
      portSpy = autofillInlineMenuIframeService["port"];
    });

    it("skips handling found mutations if excessive mutations are triggering", async () => {
      jest.useFakeTimers();
      jest
        .spyOn(
          autofillInlineMenuIframeService as any,
          "isTriggeringExcessiveMutationObserverIterations",
        )
        .mockReturnValue(true);
      jest.spyOn(autofillInlineMenuIframeService as any, "updateElementStyles");

      autofillInlineMenuIframeService["iframe"].style.visibility = "hidden";
      await flushPromises();

      expect(autofillInlineMenuIframeService["updateElementStyles"]).not.toHaveBeenCalled();
    });

    it("reverts any styles changes made directly to the iframe", async () => {
      jest.useFakeTimers();

      autofillInlineMenuIframeService["iframe"].style.position = "absolute";
      await flushPromises();

      expect(autofillInlineMenuIframeService["iframe"].style.position).toBe("fixed");
    });

    it("keeps reverting changes to the iframe once the inline menu has been closed", async () => {
      jest.useFakeTimers();
      autofillInlineMenuIframeService.close();

      autofillInlineMenuIframeService["iframe"].style.visibility = "visible";
      autofillInlineMenuIframeService["iframe"].style.height = "500px";
      await flushPromises();

      expect(autofillInlineMenuIframeService["iframe"].style.visibility).toBe("hidden");
      expect(autofillInlineMenuIframeService["iframe"].style.height).toBe("0px");
    });

    it("force closes the autofill inline menu if more than 9 foreign mutations are triggered", async () => {
      jest.useFakeTimers();
      autofillInlineMenuIframeService["foreignMutationsCount"] = 10;

      autofillInlineMenuIframeService["iframe"].src = "http://malicious-site.com";
      await flushPromises();

      expect(sendExtensionMessageSpy).toHaveBeenCalledWith("closeAutofillInlineMenu", {
        forceCloseInlineMenu: true,
      });
    });

    it("force closes the autofill overinline menulay if excessive mutations are being triggered", async () => {
      jest.useFakeTimers();
      autofillInlineMenuIframeService["mutationObserverIterations"] = 20;

      autofillInlineMenuIframeService["iframe"].src = "http://malicious-site.com";
      await flushPromises();

      expect(sendExtensionMessageSpy).toHaveBeenCalledWith("closeAutofillInlineMenu", {
        forceCloseInlineMenu: true,
      });
    });

    it("resets the excessive mutations and foreign mutation counters", async () => {
      jest.useFakeTimers();
      autofillInlineMenuIframeService["foreignMutationsCount"] = 9;
      autofillInlineMenuIframeService["mutationObserverIterations"] = 19;

      autofillInlineMenuIframeService["iframe"].src = "http://malicious-site.com";
      jest.advanceTimersByTime(2001);
      await flushPromises();

      expect(autofillInlineMenuIframeService["foreignMutationsCount"]).toBe(0);
      expect(autofillInlineMenuIframeService["mutationObserverIterations"]).toBe(0);
    });

    it("resets any mutated default attributes for the iframe", async () => {
      jest.useFakeTimers();

      autofillInlineMenuIframeService["iframe"].title = "some-other-title";
      await flushPromises();

      expect(autofillInlineMenuIframeService["iframe"].title).toBe("title");
    });
  });

  describe("destroy", () => {
    beforeEach(() => {
      autofillInlineMenuIframeService.initMenuIframe();
      autofillInlineMenuIframeService.open();
      autofillInlineMenuIframeService["iframe"].dispatchEvent(new Event(EVENTS.LOAD));
      portSpy = autofillInlineMenuIframeService["port"];
    });

    it("removes the LOAD event listener from the iframe", () => {
      const removeEventListenerSpy = jest.spyOn(
        autofillInlineMenuIframeService["iframe"],
        "removeEventListener",
      );

      autofillInlineMenuIframeService.destroy();

      expect(removeEventListenerSpy).toHaveBeenCalledWith(
        EVENTS.LOAD,
        autofillInlineMenuIframeService["handleIframeLoad"],
      );
    });

    it("clears the aria alert timeout", () => {
      jest.spyOn(autofillInlineMenuIframeService, "clearAriaAlert");
      autofillInlineMenuIframeService["ariaAlertTimeout"] = setTimeout(jest.fn(), 1000);

      autofillInlineMenuIframeService.destroy();

      expect(autofillInlineMenuIframeService.clearAriaAlert).toHaveBeenCalled();
    });

    it("clears the mutation observer iterations reset timeout", () => {
      jest.useFakeTimers();
      jest.spyOn(globalThis, "clearTimeout");
      autofillInlineMenuIframeService["mutationObserverIterationsResetTimeout"] = setTimeout(
        jest.fn(),
        1000,
      );

      autofillInlineMenuIframeService.destroy();

      expect(globalThis.clearTimeout).toHaveBeenCalled();
      expect(autofillInlineMenuIframeService["mutationObserverIterationsResetTimeout"]).toBeNull();
    });

    it("unobserves the iframe mutation observer", () => {
      const disconnectSpy = jest.spyOn(
        autofillInlineMenuIframeService["iframeMutationObserver"],
        "disconnect",
      );

      autofillInlineMenuIframeService.destroy();

      expect(disconnectSpy).toHaveBeenCalled();
    });

    it("removes the port message listeners and disconnects the port", () => {
      autofillInlineMenuIframeService.destroy();

      expect(portSpy.onMessage.removeListener).toHaveBeenCalledWith(handlePortMessageSpy);
      expect(portSpy.onDisconnect.removeListener).toHaveBeenCalledWith(handlePortDisconnectSpy);
      expect(portSpy.disconnect).toHaveBeenCalled();
      expect(autofillInlineMenuIframeService["port"]).toBeNull();
    });

    it("handles the case when the port is null", () => {
      autofillInlineMenuIframeService["port"] = null;

      expect(() => autofillInlineMenuIframeService.destroy()).not.toThrow();
    });

    it("handles the case when the iframe is undefined", () => {
      autofillInlineMenuIframeService["iframe"] = undefined as any;

      expect(() => autofillInlineMenuIframeService.destroy()).not.toThrow();
    });
  });

  describe("clearAriaAlert", () => {
    it("clears the aria alert timeout when it exists", () => {
      jest.useFakeTimers();
      jest.spyOn(globalThis, "clearTimeout");
      autofillInlineMenuIframeService["ariaAlertTimeout"] = setTimeout(jest.fn(), 1000);

      autofillInlineMenuIframeService.clearAriaAlert();

      expect(globalThis.clearTimeout).toHaveBeenCalled();
      expect(autofillInlineMenuIframeService["ariaAlertTimeout"]).toBeNull();
    });

    it("does nothing when the aria alert timeout is null", () => {
      jest.spyOn(globalThis, "clearTimeout");
      autofillInlineMenuIframeService["ariaAlertTimeout"] = null;

      autofillInlineMenuIframeService.clearAriaAlert();

      expect(globalThis.clearTimeout).not.toHaveBeenCalled();
    });
  });

  describe("unobserveIframe", () => {
    it("disconnects the iframe mutation observer", () => {
      autofillInlineMenuIframeService.initMenuIframe();
      const disconnectSpy = jest.spyOn(
        autofillInlineMenuIframeService["iframeMutationObserver"],
        "disconnect",
      );

      autofillInlineMenuIframeService["unobserveIframe"]();

      expect(disconnectSpy).toHaveBeenCalled();
    });

    it("handles the case when the mutation observer is undefined", () => {
      autofillInlineMenuIframeService["iframeMutationObserver"] = undefined as any;

      expect(() => autofillInlineMenuIframeService["unobserveIframe"]()).not.toThrow();
    });
  });

  describe("observeIframe", () => {
    beforeEach(() => {
      autofillInlineMenuIframeService.initMenuIframe();
    });

    it("observes the iframe for attribute mutations", () => {
      const observeSpy = jest.spyOn(
        autofillInlineMenuIframeService["iframeMutationObserver"],
        "observe",
      );

      autofillInlineMenuIframeService["observeIframe"]();

      expect(observeSpy).toHaveBeenCalledWith(autofillInlineMenuIframeService["iframe"], {
        attributes: true,
      });
    });
  });
});
