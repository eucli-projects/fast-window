import { useEffect, useRef, useState } from 'react'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import {
  listStoreTasks,
  STORE_TASKS_CHANGED_EVENT,
  type StoreTaskSnapshot,
  type StoreTasksChangedPayload,
} from './storeTasks'
import { mergeStoreTaskUpdate, type StoreTaskUpdateSource } from './storeTaskMerge'

export type StoreTasksMap = Map<string, StoreTaskSnapshot>

/**
 * 商店任务订阅：先建立事件订阅、再拉取快照，按单调时间戳与终态优先规则合并，
 * 保证任务进度与状态在页面往返后保留，也不会被迟到的旧快照把已取消/已完成终态倒退回运行中。
 * 任务由宿主侧驱动，本 hook 只观察，不拥有任务生命周期。
 */
export function useStoreTasks(
  onFinished?: (task: StoreTaskSnapshot) => void,
): StoreTasksMap {
  const [tasks, setTasks] = useState<StoreTasksMap>(() => new Map())
  const tasksRef = useRef(tasks)
  const onFinishedRef = useRef(onFinished)
  onFinishedRef.current = onFinished

  useEffect(() => {
    let disposed = false
    let unlisten: UnlistenFn | null = null

    const upsert = (task: StoreTaskSnapshot, source: StoreTaskUpdateSource) => {
      const merged = mergeStoreTaskUpdate(tasksRef.current, task, source)
      if (!merged.changed) return
      tasksRef.current = merged.next
      if (disposed) return
      setTasks(merged.next)
      if (merged.justFinished) {
        onFinishedRef.current?.(task)
      }
    }

    const remove = (appId: string) => {
      if (!tasksRef.current.has(appId)) return
      const next = new Map(tasksRef.current)
      next.delete(appId)
      tasksRef.current = next
      if (disposed) return
      setTasks(next)
    }

    void (async () => {
      unlisten = await listen<StoreTasksChangedPayload>(STORE_TASKS_CHANGED_EVENT, event => {
        const payload = event.payload
        if (payload?.task) upsert(payload.task, 'event')
        else if (payload?.removedAppId) remove(payload.removedAppId)
      })
      const snapshot = await listStoreTasks()
      if (disposed) return
      for (const task of snapshot) upsert(task, 'snapshot')
    })().catch(error => {
      console.warn('[app-store] failed to subscribe store tasks:', error)
    })

    return () => {
      disposed = true
      if (unlisten) unlisten()
    }
  }, [])

  return tasks
}
