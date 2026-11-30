import { AutofillOverlayPort } from "../../../enums/autofill-overlay.enum";

import { AutofillInlineMenuIframeElement } from "./autofill-inline-menu-iframe-element";

export class AutofillInlineMenuListIframe extends AutofillInlineMenuIframeElement {
  constructor(element: HTMLElement) {
    super(
      element,
      AutofillOverlayPort.List,
      {
        // The list reports the size of its content once it has rendered. Until then it
        // takes up no room and stays out of sight.
        width: "0px",
        height: "0px",
        maxHeight: "240px",
        boxShadow: "rgba(0, 0, 0, 0.16) 0px 6px 20px 0px, rgba(0, 0, 0, 0.06) 0px 1px 3px 0px",
        borderRadius: "7px",
        borderWidth: "1px",
        borderStyle: "solid",
        borderColor: "rgb(208, 213, 221)",
        pointerEvents: "none",
      },
      chrome.i18n.getMessage("bitwardenVault"),
    );
  }
}
