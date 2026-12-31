import type { StoreAppEntry } from '../../appStore/catalogTypes'
import { isStoreImageIcon, storeIconToDisplay } from '../../appStore/icon'

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value)
}

export function resolveStoreIconDisplay(item: StoreAppEntry): { src: string; text: string } {
  const icon = storeIconToDisplay(item.icon)
  if (icon && (isStoreImageIcon(icon) || isHttpUrl(icon))) {
    return { src: icon, text: '' }
  }
  const fallback = (item.name || item.id).slice(0, 1).toUpperCase() || 'A'
  return { src: '', text: icon || fallback }
}
