/**
 * When the address bar loses focus it shows the tab's address again, a moment later (so a click on
 * a suggestion still lands). The address is read when the timer fires, not when focus is lost:
 * after Enter the bar blurs before the tab has moved, and reading it early put the previous address
 * back.
 */
export function blurReset(
  currentAddress: () => string,
  setValue: (v: string) => void,
  isFocused: () => boolean,
  delayMs = 150,
): () => void {
  return () => {
    setTimeout(() => { if (!isFocused()) setValue(currentAddress()) }, delayMs)
  }
}
