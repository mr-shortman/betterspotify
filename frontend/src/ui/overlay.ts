const DIALOG = '[role="dialog"][aria-modal="true"]';

/** True while a dialog or menu is open: Escape then belongs to it and not to what lies below. */
export function overlayOpen(): boolean {
  return document.querySelector(`[role="menu"], ${DIALOG}`) !== null;
}

export function dialogOpen(): boolean {
  return document.querySelector(DIALOG) !== null;
}
