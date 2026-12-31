export function isDataImageUrl(value: string): boolean {
  return value.startsWith('data:image/')
}
