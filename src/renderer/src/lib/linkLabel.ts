/** The link the internal IP is read from, as the HUD and the IP card receive it. */
export interface ShownLink { type: 'wifi' | 'wired' | 'tunnel' | 'unknown'; name: string }

/** The network named beside the internal IP: the SSID (or "Wi-Fi" when the SSID
 *  is withheld), the tunnel adapter's own name, or the localised word for a
 *  wired link. Empty when the link is not known, and nothing is shown then. */
export function linkLabel(link: ShownLink | undefined, t: (key: string) => string): string {
  if (link?.type === 'wifi') return link.name || 'Wi-Fi'
  if (link?.type === 'tunnel') return link.name
  if (link?.type === 'wired') return t('overlay.wired')
  return ''
}
