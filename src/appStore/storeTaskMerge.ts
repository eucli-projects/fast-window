import type { StoreTaskSnapshot } from './storeTasks'

export type StoreTaskUpdateSource = 'event' | 'snapshot'

/**
 * 判断新到达的任务快照是否应覆盖当前前端视图态。
 *
 * 关键不变量：
 * 1. 更旧的 `updatedAtMs` 绝不覆盖更新状态；
 * 2. 初次拉取的全量快照（`snapshot`）在同时间戳下绝不覆盖已经由实时事件推进的状态，
 *    避免极速取消时迟到的「正在取消…」快照把已收敛的 `canceled` 终态倒退回运行中；
 * 3. 同一轮任务（`startedAtMs <= prev.startedAtMs`）一旦进入终态，绝不倒退回 `running`，
 *    而新一轮重开任务（`startedAtMs > prev.startedAtMs`）允许正常接管。
 */
export function shouldApplyStoreTaskUpdate(
  prev: StoreTaskSnapshot | undefined,
  incoming: StoreTaskSnapshot,
  source: StoreTaskUpdateSource,
): boolean {
  if (!prev) return true
  if (prev.updatedAtMs > incoming.updatedAtMs) return false
  if (source === 'snapshot' && prev.updatedAtMs === incoming.updatedAtMs) return false
  if (
    prev.status !== 'running'
    && incoming.status === 'running'
    && incoming.startedAtMs <= prev.startedAtMs
  ) {
    return false
  }
  return true
}

export function mergeStoreTaskUpdate(
  current: ReadonlyMap<string, StoreTaskSnapshot>,
  incoming: StoreTaskSnapshot,
  source: StoreTaskUpdateSource,
): { next: Map<string, StoreTaskSnapshot>; changed: boolean; justFinished: boolean } {
  const prev = current.get(incoming.appId)
  if (!shouldApplyStoreTaskUpdate(prev, incoming, source)) {
    return { next: current as Map<string, StoreTaskSnapshot>, changed: false, justFinished: false }
  }
  const next = new Map(current)
  next.set(incoming.appId, incoming)
  const justFinished = source === 'event' && prev?.status === 'running' && incoming.status !== 'running'
  return { next, changed: true, justFinished }
}
