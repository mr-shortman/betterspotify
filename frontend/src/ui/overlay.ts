/** True while a dialog or menu is open: Escape then belongs to it and not to what lies below. */
export function overlayOpen(): boolean {
  return document.querySelector('[role="menu"], [role="dialog"][aria-modal="true"]') !== null;
}
