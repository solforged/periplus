/** DOM predicates. Pure reads; no state. */

const NON_TEXT_INPUTS: Record<string, true> = {
  button: true,
  checkbox: true,
  color: true,
  file: true,
  hidden: true,
  image: true,
  radio: true,
  range: true,
  reset: true,
  submit: true,
};

/** ARIA roles whose widgets handle printable keys themselves (typing, typeahead, or editing). */
const KEYBOARD_ROLES = [
  "textbox",
  "searchbox",
  "combobox",
  "listbox",
  "spinbutton",
  "slider",
  "grid",
  "treegrid",
  "tree",
  "menu",
  "menubar",
  "radiogroup",
  "application",
];
const KEYBOARD_ROLE_SELECTOR = KEYBOARD_ROLES.map((role) => `[role~="${role}"]`).join(",");

/** Open or closed shadow root hosted by `el`. Closed roots are only probed on custom elements. */
export function shadowRootOf(el: Element): ShadowRoot | null {
  if (el.shadowRoot) return el.shadowRoot;
  return el.localName.includes("-") && el instanceof HTMLElement ? chrome.dom.openOrClosedShadowRoot(el) : null;
}

/** The focused element, descending through open and closed shadow roots. */
export function deepActiveElement(): Element | null {
  let el = document.activeElement;
  while (el) {
    const inner = el.shadowRoot?.activeElement ?? (el instanceof HTMLElement ? chrome.dom.openOrClosedShadowRoot(el) : null)?.activeElement;
    if (!inner) return el;
    el = inner;
  }
  return el;
}

/** The innermost element at a viewport point, descending through open and closed shadow roots. */
export function deepElementFromPoint(x: number, y: number): Element | null {
  let el = document.elementFromPoint(x, y);
  while (el) {
    const inner = shadowRootOf(el)?.elementFromPoint(x, y);
    if (!inner || inner === el) return el;
    el = inner;
  }
  return el;
}

/** Parent across shadow boundaries. */
export function composedParent(node: Node): Node | null {
  return node.parentNode instanceof ShadowRoot ? node.parentNode.host : node.parentNode;
}

/** True for elements the user types text into: text inputs, textareas, contenteditable, EditContext. */
export function isTextEntry(el: Element): boolean {
  if (el instanceof HTMLInputElement) return NON_TEXT_INPUTS[el.type] !== true;
  if (el instanceof HTMLTextAreaElement) return true;
  // EditContext editors (e.g. Google Docs) are not contenteditable.
  return el instanceof HTMLElement && (el.isContentEditable || ("editContext" in el && el.editContext != null));
}

/** True if keystrokes aimed at `el` belong to the page: text entry, editors, and keyboard-driven widgets. */
export function ownsKeys(el: Element): boolean {
  if (isTextEntry(el)) return true;
  if (el instanceof HTMLSelectElement || el instanceof HTMLEmbedElement || el instanceof HTMLObjectElement) return true;
  if (el.hasAttribute("aria-activedescendant")) return true;
  return el.closest(KEYBOARD_ROLE_SELECTOR) !== null;
}
