/**
 * Whether focus has already moved on from a closing overlay, to a control
 * outside it. Radix hands focus back to an overlay's trigger only once its
 * exit animation has finished. By then the overlay's own choice may have
 * opened a dialog, or the person may have gone to another control. Focus
 * still inside the overlay, or dropped to the page body when it unmounted,
 * has not moved on.
 */
export function hasFocusMovedOn(event: Event): boolean {
  const active = document.activeElement;
  const overlay = event.currentTarget;
  return (
    active !== null &&
    active !== document.body &&
    !(overlay instanceof Node && overlay.contains(active))
  );
}

/**
 * The `onCloseAutoFocus` of every overlay primitive in this folder that hands
 * focus back: it leaves focus alone once it has moved on. Taking it back would
 * pull focus out of the dialog a menu entry opened, and so close any picker
 * already open in it.
 *
 * The caller's own handler runs first and can still place focus itself.
 */
export function keepMovedFocus(
  onCloseAutoFocus: ((event: Event) => void) | undefined
): (event: Event) => void {
  return (event) => {
    onCloseAutoFocus?.(event);
    if (!event.defaultPrevented && hasFocusMovedOn(event)) {
      event.preventDefault();
    }
  };
}
