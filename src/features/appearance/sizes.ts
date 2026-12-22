/** The original's three text sizes (ui:SmallFont, ui:MediumFont, ui:LargeFont) as zoom factors. */
export const TEXT_SIZES = { small: 0.9, medium: 1, large: 1.2 } as const
export type TextSize = keyof typeof TEXT_SIZES
/** The named size nearest to a zoom factor. */
export function sizeOf(zoom: number): TextSize {
  return (Object.keys(TEXT_SIZES) as TextSize[]).reduce((a, b) => (Math.abs(TEXT_SIZES[b] - zoom) < Math.abs(TEXT_SIZES[a] - zoom) ? b : a))
}
