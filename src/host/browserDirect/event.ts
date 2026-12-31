// 浏览器直连档的 `@tauri-apps/api/event` 适配层。
// 保留与真实宿主一致的订阅/取消契约，并支持直连测试主动派发内存事件。

export type UnlistenFn = () => void

export type Event<T> = {
  event: string
  id: number
  payload: T
}

type EventHandler = (event: Event<unknown>) => void

const listeners = new Map<string, Set<EventHandler>>()
let nextEventId = 1

export function listen<T>(
  eventName: string,
  handler: (event: Event<T>) => void,
): Promise<UnlistenFn> {
  const bucket = listeners.get(eventName) ?? new Set<EventHandler>()
  const wrapped = handler as EventHandler
  bucket.add(wrapped)
  listeners.set(eventName, bucket)
  return Promise.resolve(() => {
    const current = listeners.get(eventName)
    if (!current) return
    current.delete(wrapped)
    if (current.size === 0) listeners.delete(eventName)
  })
}

export function emitBrowserDirectEvent<T>(eventName: string, payload: T): void {
  const bucket = listeners.get(eventName)
  if (!bucket) return
  const event: Event<T> = { event: eventName, id: nextEventId++, payload }
  for (const handler of bucket) {
    handler(event as Event<unknown>)
  }
}
