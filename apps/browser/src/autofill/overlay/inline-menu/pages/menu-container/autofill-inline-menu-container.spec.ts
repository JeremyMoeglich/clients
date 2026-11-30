import { AutofillOverlayPort } from "../../../../enums/autofill-overlay.enum";
import { createPortSpyMock } from "../../../../spec/autofill-mocks";
import { postWindowMessage } from "../../../../spec/testing-utils";

import { AutofillInlineMenuContainer } from "./autofill-inline-menu-container";

describe("AutofillInlineMenuContainer", () => {
  const portKey = "testPortKey";
  const extensionOrigin = "chrome-extension://test-extension-id";
  const iframeUrl = `${extensionOrigin}/overlay/menu-list.html`;
  const pageTitle = "Example";
  let autofillInlineMenuContainer: AutofillInlineMenuContainer;
  let connectedPort: chrome.runtime.Port;

  const createContainer = () => {
    // A container keeps listening for as long as its page exists, which in these tests
    // would have the one of an earlier test respond to the messages of a later one.
    if (autofillInlineMenuContainer) {
      globalThis.removeEventListener("message", autofillInlineMenuContainer["handleWindowMessage"]);
    }
    autofillInlineMenuContainer = new AutofillInlineMenuContainer();
  };

  beforeEach(() => {
    jest
      .spyOn(chrome.runtime, "getURL")
      .mockImplementation((path = "") => `${extensionOrigin}/${path}`);
    connectedPort = createPortSpyMock(AutofillOverlayPort.ListMessageConnector);
    (chrome.runtime.connect as jest.Mock).mockReturnValue(connectedPort);
    globalThis.location.hash = "";
    globalThis.document.body.innerHTML = "";
    createContainer();
  });

  afterEach(() => {
    globalThis.location.hash = "";
    jest.clearAllMocks();
  });

  describe("loading the inline menu page ahead of time", () => {
    it("does not load a page when the container is not told which one it holds", () => {
      expect(autofillInlineMenuContainer["inlineMenuPageIframe"]).toBeNull();
      expect(globalThis.document.querySelector("iframe")).toBeNull();
    });

    it.each([
      ["#list", "overlay/menu-list.html"],
      ["#button", "overlay/menu-button.html"],
    ])("loads the page named by the %s fragment as soon as it is created", (hash, page) => {
      globalThis.location.hash = hash;

      createContainer();

      const iframe = autofillInlineMenuContainer["inlineMenuPageIframe"];
      expect(iframe.getAttribute("src")).toBe(`${extensionOrigin}/${page}`);
      expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
      expect(iframe.isConnected).toBe(true);
      expect(chrome.runtime.connect).not.toHaveBeenCalled();
    });

    it("ignores a fragment that does not name an inline menu page", () => {
      globalThis.location.hash = "#popup/index.html";

      createContainer();

      expect(autofillInlineMenuContainer["inlineMenuPageIframe"]).toBeNull();
    });

    it("initializes a page that was loaded ahead of time without loading it again", () => {
      globalThis.location.hash = "#list";
      createContainer();
      const iframe = autofillInlineMenuContainer["inlineMenuPageIframe"];
      jest.spyOn(iframe.contentWindow, "postMessage");
      iframe.dispatchEvent(new Event("load"));
      const message = {
        command: "initAutofillInlineMenuList",
        iframeUrl,
        pageTitle,
        portKey,
        portName: AutofillOverlayPort.ListMessageConnector,
      };

      postWindowMessage(message, extensionOrigin);

      expect(autofillInlineMenuContainer["inlineMenuPageIframe"]).toBe(iframe);
      expect(globalThis.document.querySelectorAll("iframe")).toHaveLength(1);
      expect(iframe.getAttribute("title")).toBe(pageTitle);
      expect(chrome.runtime.connect).toHaveBeenCalledWith({ name: message.portName });
      expect(iframe.contentWindow.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ ...message, token: expect.any(String) }),
        "*",
      );
    });

    it("holds the initialization back until a page that is still loading has loaded", () => {
      globalThis.location.hash = "#list";
      createContainer();
      const iframe = autofillInlineMenuContainer["inlineMenuPageIframe"];
      jest.spyOn(iframe.contentWindow, "postMessage");
      const message = {
        command: "initAutofillInlineMenuList",
        iframeUrl,
        pageTitle,
        portKey,
        portName: AutofillOverlayPort.ListMessageConnector,
      };

      postWindowMessage(message, extensionOrigin);
      expect(chrome.runtime.connect).not.toHaveBeenCalled();

      iframe.dispatchEvent(new Event("load"));

      expect(chrome.runtime.connect).toHaveBeenCalledTimes(1);
      expect(iframe.contentWindow.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ ...message, token: expect.any(String) }),
        "*",
      );
    });
  });

  describe("opening the inline menu more than once", () => {
    const message = {
      command: "initAutofillInlineMenuList",
      iframeUrl,
      pageTitle,
      portKey,
      portName: AutofillOverlayPort.ListMessageConnector,
    };
    let iframe: HTMLIFrameElement;

    beforeEach(() => {
      postWindowMessage(message, extensionOrigin);
      iframe = autofillInlineMenuContainer["inlineMenuPageIframe"];
      jest.spyOn(iframe.contentWindow, "postMessage");
      iframe.dispatchEvent(new Event("load"));
    });

    it("initializes the page again over a connection of its own", () => {
      const secondPort = createPortSpyMock(AutofillOverlayPort.ListMessageConnector);
      (chrome.runtime.connect as jest.Mock).mockReturnValue(secondPort);

      postWindowMessage({ ...message, portKey: "secondPortKey" }, extensionOrigin);

      expect(connectedPort.disconnect).toHaveBeenCalled();
      expect(autofillInlineMenuContainer["port"]).toBe(secondPort);
      expect(autofillInlineMenuContainer["inlineMenuPageIframe"]).toBe(iframe);
      expect(iframe.contentWindow.postMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({ portKey: "secondPortKey", token: expect.any(String) }),
        "*",
      );
    });

    it("has the page let go of what it shows and disconnects when the inline menu closes", () => {
      postWindowMessage({ command: "resetAutofillInlineMenuPage", portKey });

      expect(iframe.contentWindow.postMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({
          command: "resetAutofillInlineMenuPage",
          token: expect.any(String),
        }),
        "*",
      );
      expect(connectedPort.disconnect).toHaveBeenCalled();
      expect(autofillInlineMenuContainer["port"]).toBeNull();
    });

    it("does not take a closure from the inline menu page itself", () => {
      const token = autofillInlineMenuContainer["token"];

      postWindowMessage(
        { command: "resetAutofillInlineMenuPage", portKey, token },
        "null",
        iframe.contentWindow as any,
      );

      expect(connectedPort.disconnect).not.toHaveBeenCalled();
      expect(connectedPort.postMessage).not.toHaveBeenCalled();
    });

    it("lets go of a connection that the background script closed", () => {
      const handleDisconnect = (connectedPort.onDisconnect.addListener as jest.Mock).mock
        .calls[0][0];

      handleDisconnect(connectedPort);

      expect(autofillInlineMenuContainer["port"]).toBeNull();
    });
  });

  describe("initializing the inline menu iframe", () => {
    it("sets the default iframe attributes to the message values", () => {
      const message = {
        command: "initAutofillInlineMenuList",
        iframeUrl,
        pageTitle,
        portKey,
        portName: AutofillOverlayPort.List,
      };

      postWindowMessage(message, extensionOrigin);

      expect(autofillInlineMenuContainer["defaultIframeAttributes"].src).toBe(message.iframeUrl);
      expect(autofillInlineMenuContainer["defaultIframeAttributes"].title).toBe(message.pageTitle);
      expect(autofillInlineMenuContainer["portName"]).toBe(message.portName);
    });

    it("sets up a onLoad listener on the iframe that sets up the background port message listener", async () => {
      const message = {
        command: "initAutofillInlineMenuButton",
        iframeUrl,
        pageTitle,
        portKey,
        portName: AutofillOverlayPort.Button,
      };

      postWindowMessage(message, extensionOrigin);

      jest.spyOn(autofillInlineMenuContainer["inlineMenuPageIframe"].contentWindow, "postMessage");
      autofillInlineMenuContainer["inlineMenuPageIframe"].dispatchEvent(new Event("load"));

      expect(chrome.runtime.connect).toHaveBeenCalledWith({ name: message.portName });
      const expectedMessage = expect.objectContaining({
        ...message,
        token: expect.any(String),
      });
      expect(
        autofillInlineMenuContainer["inlineMenuPageIframe"].contentWindow.postMessage,
      ).toHaveBeenCalledWith(expectedMessage, "*");
    });

    it("ignores initialization when URLs are not from extension origin", () => {
      const invalidIframeUrlMessage = {
        command: "initAutofillInlineMenuList",
        iframeUrl: "https://malicious.com/overlay/menu-list.html",
        pageTitle,
        portKey,
        portName: AutofillOverlayPort.List,
      };

      postWindowMessage(invalidIframeUrlMessage, extensionOrigin);
      expect(autofillInlineMenuContainer["inlineMenuPageIframe"]).toBeNull();
      expect(chrome.runtime.connect).not.toHaveBeenCalled();

      createContainer();

      const invalidStyleSheetUrlMessage = {
        command: "initAutofillInlineMenuList",
        iframeUrl,
        pageTitle,
        portKey,
        portName: AutofillOverlayPort.List,
        styleSheetUrl: "https://malicious.com/styles.css",
      };

      postWindowMessage(invalidStyleSheetUrlMessage, extensionOrigin);
      expect(autofillInlineMenuContainer["inlineMenuPageIframe"]).toBeNull();
      expect(chrome.runtime.connect).not.toHaveBeenCalled();
    });
  });

  describe("handling window messages", () => {
    let iframe: HTMLIFrameElement;
    let port: chrome.runtime.Port;

    beforeEach(() => {
      const message = {
        command: "initAutofillInlineMenuButton",
        iframeUrl,
        pageTitle,
        portKey,
        portName: AutofillOverlayPort.Button,
      };

      postWindowMessage(message, extensionOrigin);

      iframe = autofillInlineMenuContainer["inlineMenuPageIframe"];
      jest.spyOn(iframe.contentWindow, "postMessage");
      port = createPortSpyMock(AutofillOverlayPort.Button);
      autofillInlineMenuContainer["port"] = port;
    });

    it("ignores messages that do not contain a portKey", () => {
      const message = { command: "checkInlineMenuButtonFocused" };

      postWindowMessage(message, "*", iframe.contentWindow as any);

      expect(port.postMessage).not.toHaveBeenCalled();
    });

    it("ignores messages if the inline menu iframe has not been created", () => {
      autofillInlineMenuContainer["inlineMenuPageIframe"] = null;
      const message = { command: "checkInlineMenuButtonFocused", portKey };

      postWindowMessage(message, "*", iframe.contentWindow as any);

      expect(port.postMessage).not.toHaveBeenCalled();
    });

    it("ignores messages that do not come from either the parent frame or the inline menu iframe", () => {
      const randomIframe = document.createElement("iframe");
      const message = { command: "checkInlineMenuButtonFocused", portKey };

      postWindowMessage(message, "*", randomIframe.contentWindow as any);

      expect(port.postMessage).not.toHaveBeenCalled();
    });

    it("ignores messages that come from an invalid origin", () => {
      const message = { command: "checkInlineMenuButtonFocused", portKey };

      postWindowMessage(message, "https://example.com", iframe.contentWindow as any);

      expect(port.postMessage).not.toHaveBeenCalled();
    });

    it("posts a message to the background from the inline menu iframe", () => {
      const token = autofillInlineMenuContainer["token"];
      const message = { command: "checkInlineMenuButtonFocused", portKey, token };

      postWindowMessage(message, "null", iframe.contentWindow as any);

      expect(port.postMessage).toHaveBeenCalledWith(message);
    });

    it("posts a message to the inline menu iframe from the parent", () => {
      const message = { command: "checkInlineMenuButtonFocused", portKey };

      postWindowMessage(message);

      const expectedMessage = expect.objectContaining({
        ...message,
        token: expect.any(String),
      });
      expect(iframe.contentWindow.postMessage).toHaveBeenCalledWith(expectedMessage, "*");
    });

    it("ignores messages from iframe with invalid token", () => {
      const message = { command: "checkInlineMenuButtonFocused", portKey, token: "invalid-token" };

      postWindowMessage(message, "null", iframe.contentWindow as any);

      expect(port.postMessage).not.toHaveBeenCalled();
    });

    it("ignores messages from iframe with commands not in the allowlist", () => {
      const token = autofillInlineMenuContainer["token"];
      const message = { command: "maliciousCommand", portKey, token };

      postWindowMessage(message, "null", iframe.contentWindow as any);

      expect(port.postMessage).not.toHaveBeenCalled();
    });
  });

  describe("isExtensionUrlWithOrigin", () => {
    it("validates extension URLs with matching origin", () => {
      const url = "chrome-extension://test-id/path/to/file.html";
      const origin = "chrome-extension://test-id";

      expect(autofillInlineMenuContainer["isExtensionUrlWithOrigin"](url, origin)).toBe(true);
    });

    it("rejects extension URLs with mismatched origin", () => {
      const url = "chrome-extension://test-id/path/to/file.html";
      const origin = "chrome-extension://different-id";

      expect(autofillInlineMenuContainer["isExtensionUrlWithOrigin"](url, origin)).toBe(false);
    });

    it("validates extension URL against its own origin when no expectedOrigin provided", () => {
      const url = "moz-extension://test-id/path/to/file.html";

      expect(autofillInlineMenuContainer["isExtensionUrlWithOrigin"](url)).toBe(true);
    });

    it("rejects non-extension protocols", () => {
      const url = "https://example.com/path";
      const origin = "https://example.com";

      expect(autofillInlineMenuContainer["isExtensionUrlWithOrigin"](url, origin)).toBe(false);
    });

    it("rejects empty or invalid URLs", () => {
      expect(autofillInlineMenuContainer["isExtensionUrlWithOrigin"]("")).toBe(false);
      expect(autofillInlineMenuContainer["isExtensionUrlWithOrigin"]("not-a-url")).toBe(false);
    });
  });
});
