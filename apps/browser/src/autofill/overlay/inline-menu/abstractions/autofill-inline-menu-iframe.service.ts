import { InlineMenuListAnchor } from "../../../background/abstractions/overlay.background";

export type AutofillInlineMenuIframeExtensionMessage = {
  command: string;
  styles?: Partial<CSSStyleDeclaration>;
  anchor?: InlineMenuListAnchor | null;
  theme?: string;
  portKey?: string;
  generatedPassword?: string;
  refreshPassword?: boolean;
  showAnimations?: boolean;
};

export type AutofillInlineMenuIframeExtensionMessageParam = {
  message: AutofillInlineMenuIframeExtensionMessage;
};

export type BackgroundPortMessageHandlers = {
  [key: string]: CallableFunction;
  initAutofillInlineMenuButton: ({
    message,
  }: AutofillInlineMenuIframeExtensionMessageParam) => void;
  initAutofillInlineMenuList: ({ message }: AutofillInlineMenuIframeExtensionMessageParam) => void;
  updateAutofillInlineMenuPosition: ({
    message,
  }: AutofillInlineMenuIframeExtensionMessageParam) => void;
  toggleAutofillInlineMenuHidden: ({
    message,
  }: AutofillInlineMenuIframeExtensionMessageParam) => void;
  updateAutofillInlineMenuColorScheme: () => void;
  fadeInAutofillInlineMenuIframe: () => void;
  autofillInlineMenuPageReady: () => void;
  updateAutofillInlineMenuGeneratedPassword: ({
    message,
  }: AutofillInlineMenuIframeExtensionMessageParam) => void;
};

export interface AutofillInlineMenuIframeService {
  initMenuIframe(): void;
  open(): void;
  close(): void;
  getIsOpen(): boolean;
  hasStaleConnection(): boolean;
  getIframeRect(): DOMRect | null;
  destroy(): void;
}
