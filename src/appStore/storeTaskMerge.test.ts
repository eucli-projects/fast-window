import { describe, expect, it } from 'vitest'
import type { StoreTaskSnapshot } from './storeTasks'
import { mergeStoreTaskUpdate } from './storeTaskMerge'

function makeTask(patch: Partial<StoreTaskSnapshot>): StoreTaskSnapshot {
  return {
    appId: 'demo-app',
    appName: 'Demo App',
    action: 'update',
    phase: 'downloading',
    status: 'running',
    cancelRequested: false,
    startedAtMs: 1000,
    updatedAtMs: 1000,
    ...patch,
  }
}

describe('商店任务快照合并规则 storeTaskMerge', () => {
  it('极速取消场景下，同时间戳迟到的 running/cancelRequested 快照不能把已取消终态倒退回正在取消', () => {
    const canceled = makeTask({
      status: 'canceled',
      cancelRequested: true,
      updatedAtMs: 1050,
      finishedAtMs: 1050,
    })
    const staleCancelingSnapshot = makeTask({
      status: 'running',
      cancelRequested: true,
      updatedAtMs: 1050,
    })

    const initial = new Map<string, StoreTaskSnapshot>([[canceled.appId, canceled]])
    const merged = mergeStoreTaskUpdate(initial, staleCancelingSnapshot, 'snapshot')

    expect(merged.changed).toBe(false)
    expect(merged.next.get('demo-app')?.status).toBe('canceled')
  })

  it('同一轮任务已进入终态后，即使收到更晚到达的同轮 running 事件也不倒退', () => {
    const canceled = makeTask({
      status: 'canceled',
      cancelRequested: true,
      startedAtMs: 1000,
      updatedAtMs: 1050,
      finishedAtMs: 1050,
    })
    const lateSameRunRunning = makeTask({
      status: 'running',
      cancelRequested: true,
      startedAtMs: 1000,
      updatedAtMs: 1051,
    })

    const initial = new Map<string, StoreTaskSnapshot>([[canceled.appId, canceled]])
    const merged = mergeStoreTaskUpdate(initial, lateSameRunRunning, 'event')

    expect(merged.changed).toBe(false)
    expect(merged.next.get('demo-app')?.status).toBe('canceled')
  })

  it('取消后用户重新发起新一轮下载（startedAtMs 更大）可以正常覆盖旧终态', () => {
    const canceled = makeTask({
      status: 'canceled',
      cancelRequested: true,
      startedAtMs: 1000,
      updatedAtMs: 1050,
      finishedAtMs: 1050,
    })
    const restarted = makeTask({
      status: 'running',
      cancelRequested: false,
      startedAtMs: 1051,
      updatedAtMs: 1051,
    })

    const initial = new Map<string, StoreTaskSnapshot>([[canceled.appId, canceled]])
    const merged = mergeStoreTaskUpdate(initial, restarted, 'event')

    expect(merged.changed).toBe(true)
    expect(merged.justFinished).toBe(false)
    expect(merged.next.get('demo-app')?.status).toBe('running')
    expect(merged.next.get('demo-app')?.cancelRequested).toBe(false)
  })

  it('实时事件将运行中任务推进到 canceled 或 succeeded 时正确标记 justFinished', () => {
    const running = makeTask({
      status: 'running',
      cancelRequested: true,
      updatedAtMs: 1020,
    })
    const canceled = makeTask({
      status: 'canceled',
      cancelRequested: true,
      updatedAtMs: 1021,
      finishedAtMs: 1021,
    })

    const initial = new Map<string, StoreTaskSnapshot>([[running.appId, running]])
    const merged = mergeStoreTaskUpdate(initial, canceled, 'event')

    expect(merged.changed).toBe(true)
    expect(merged.justFinished).toBe(true)
    expect(merged.next.get('demo-app')?.status).toBe('canceled')
  })
})
