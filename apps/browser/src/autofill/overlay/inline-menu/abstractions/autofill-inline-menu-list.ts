import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";

import {
  InlineMenuCipherData,
  InlineMenuKeyboardCommand,
} from "../../../background/abstractions/overlay.background";
import { InlineMenuFillType } from "../../../enums/autofill-overlay.enum";

type AutofillInlineMenuListMessage = { command: string };

export type UpdateAutofillInlineMenuListCiphersParams = {
  ciphers: InlineMenuCipherData[];
  showInlineMenuAccountCreation?: boolean;
  showPasskeysLabels?: boolean;
};

export type UpdateAutofillInlineMenuListFilterMessage = AutofillInlineMenuListMessage & {
  filterQuery?: string | null;
  openedExplicitly?: boolean;
  usernameHint?: string | null;
  fillsPassword?: boolean;
  maxWidth?: number;
};

export type AutofillInlineMenuListKeyboardCommandMessage = AutofillInlineMenuListMessage & {
  key: InlineMenuKeyboardCommand;
};

export type UpdateAutofillInlineMenuListCiphersMessage = AutofillInlineMenuListMessage &
  UpdateAutofillInlineMenuListCiphersParams;

export type UpdateAutofillInlineMenuGeneratedPasswordMessage = AutofillInlineMenuListMessage & {
  generatedPassword: string;
};

export type InitAutofillInlineMenuListMessage = AutofillInlineMenuListMessage & {
  authStatus: AuthenticationStatus;
  styleSheetUrl: string;
  theme: string;
  translations: Record<string, string>;
  ciphers?: InlineMenuCipherData[];
  inlineMenuFillType?: InlineMenuFillType;
  showInlineMenuAccountCreation?: boolean;
  showPasskeysLabels?: boolean;
  portKey: string;
  token: string;
  generatedPassword?: string;
  showSaveLoginMenu?: boolean;
  showAnimations?: boolean;
  /** The text typed into the focused field, which the listed ciphers are narrowed down to. */
  filterQuery?: string | null;
  /** Identifies whether the user asked for the list directly, rather than it opening on focus. */
  openedExplicitly?: boolean;
  /** The username that the form of the focused field already holds, if it is not that field. */
  usernameHint?: string | null;
  /** Identifies whether the focused field is one that takes the password of a login. */
  fillsPassword?: boolean;
  /** The most room, in pixels, that the list may take up sideways. */
  maxWidth?: number;
};

export type AutofillInlineMenuListWindowMessageHandlers = {
  [key: string]: CallableFunction;
  initAutofillInlineMenuList: ({ message }: { message: InitAutofillInlineMenuListMessage }) => void;
  checkAutofillInlineMenuListFocused: () => void;
  updateAutofillInlineMenuListCiphers: ({
    message,
  }: {
    message: UpdateAutofillInlineMenuListCiphersMessage;
  }) => void;
  updateAutofillInlineMenuGeneratedPassword: ({
    message,
  }: {
    message: UpdateAutofillInlineMenuGeneratedPasswordMessage;
  }) => void;
  focusAutofillInlineMenuList: () => void;
  resetAutofillInlineMenuPage: () => void;
  updateAutofillInlineMenuListFilter: ({
    message,
  }: {
    message: UpdateAutofillInlineMenuListFilterMessage;
  }) => void;
  autofillInlineMenuListKeyboardCommand: ({
    message,
  }: {
    message: AutofillInlineMenuListKeyboardCommandMessage;
  }) => void;
};
