/** The last part of an address as a person would write it. */
export const nameOf = (url: string): string => {
  const { pathname, host } = new URL(url)
  const last = pathname.split('/').filter(Boolean).pop()
  if (!last) return host
  try { return decodeURIComponent(last) } catch { return last }
}
