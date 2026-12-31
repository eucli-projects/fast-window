import { useCallback, useEffect, useRef, useState } from 'react'
import type { HostUpdateEntry } from '../appStore/catalogTypes'
import { listenHostUpdateCheckTick, type HostUpdateUnlistenFn } from '../host/hostUpdateBridge'
import { checkHostUpdate, type HostUpdateCheckResult } from './hostUpdateClient'
import {
  DEFAULT_HOST_UPDATE_CHECK_INTERVAL_MINUTES,
  evaluateHostUpdateSettingsTransition,
  normalizeHostAutoUpdatePreferences,
  resolveVisibleHostUpdateBadge,
  type HostAutoUpdatePreferences,
} from './hostUpdatePolicy'
import {
  dismissHostUpdateVersion,
  getHostAutoUpdatePreferences,
  HOST_AUTO_UPDATE_CHECK_SETTINGS_CHANGED_EVENT,
  syncHostUpdateSchedule,
} from './hostUpdatePreferences'

export type HostUpdateCheckState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'current'; remoteVersion: string }
  | { kind: 'missing' }
  | { kind: 'available'; update: HostUpdateEntry }
  | { kind: 'error'; message: string }

export function useHostUpdateCheck(currentVersion: string) {
  const [state, setState] = useState<HostUpdateCheckState>({ kind: 'idle' })
  const abortRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      abortRef.current?.abort()
    }
  }, [])

  const check = useCallback(async (): Promise<HostUpdateCheckResult | null> => {
    abortRef.current?.abort()
    const ctrl = new AbortController()
    abortRef.current = ctrl
    setState({ kind: 'checking' })

    try {
      const result = await checkHostUpdate(currentVersion, ctrl.signal)
      if (ctrl.signal.aborted || !mountedRef.current) return null
      if (result.status === 'available') setState({ kind: 'available', update: result.update })
      else if (result.status === 'current') setState({ kind: 'current', remoteVersion: result.remoteVersion })
      else setState({ kind: 'missing' })
      return result
    } catch (error: any) {
      if (ctrl.signal.aborted || !mountedRef.current) return null
      const message = String(error?.message || error || '检查更新失败')
      setState({ kind: 'error', message })
      return null
    }
  }, [currentVersion])

  const reset = useCallback(() => {
    abortRef.current?.abort()
    setState({ kind: 'idle' })
  }, [])

  return { state, check, reset }
}

const DEFAULT_PREFERENCES: HostAutoUpdatePreferences = {
  enabled: false,
  intervalMinutes: DEFAULT_HOST_UPDATE_CHECK_INTERVAL_MINUTES,
  dismissedVersion: null,
}

export function useHostAutoUpdateController(appVersion: string) {
  const [preferences, setPreferences] = useState<HostAutoUpdatePreferences>(DEFAULT_PREFERENCES)
  const preferencesRef = useRef(preferences)
  const appVersionRef = useRef(appVersion)
  appVersionRef.current = appVersion
  const { state: checkState, check, reset } = useHostUpdateCheck(appVersion)

  useEffect(() => {
    if (!appVersion) return
    let cancelled = false
    void (async () => {
      const loaded = await getHostAutoUpdatePreferences()
      if (cancelled) return
      preferencesRef.current = loaded
      setPreferences(loaded)
      await syncHostUpdateSchedule(loaded.enabled, loaded.intervalMinutes)
      if (!cancelled && loaded.enabled) await check()
    })().catch(error => {
      console.warn('[host-update] automatic check failed:', error)
    })
    return () => {
      cancelled = true
    }
  }, [appVersion, check])

  useEffect(() => {
    let disposed = false
    let unlistenTick: HostUpdateUnlistenFn | null = null

    const onSettingsChanged = (event: Event) => {
      const detail = (event as CustomEvent<Partial<HostAutoUpdatePreferences>>).detail ?? {}
      const next = normalizeHostAutoUpdatePreferences(detail)
      const prev = preferencesRef.current
      preferencesRef.current = next
      setPreferences(next)
      const transition = evaluateHostUpdateSettingsTransition(prev, next)
      if (transition.shouldResetCheckState) {
        reset()
      } else if (transition.shouldCheckImmediately && appVersionRef.current) {
        void check()
      }
    }

    window.addEventListener(HOST_AUTO_UPDATE_CHECK_SETTINGS_CHANGED_EVENT, onSettingsChanged)
    void listenHostUpdateCheckTick(() => {
      if (preferencesRef.current.enabled && appVersionRef.current) {
        void check()
      }
    })
      .then(unlisten => {
        if (disposed) unlisten()
        else unlistenTick = unlisten
      })
      .catch(error => {
        console.warn('[host-update] failed to subscribe periodic tick:', error)
      })

    return () => {
      disposed = true
      window.removeEventListener(HOST_AUTO_UPDATE_CHECK_SETTINGS_CHANGED_EVENT, onSettingsChanged)
      if (unlistenTick) unlistenTick()
    }
  }, [check, reset])

  const prompt = resolveVisibleHostUpdateBadge({
    autoCheckEnabled: preferences.enabled,
    checkState,
    dismissedVersion: preferences.dismissedVersion,
  })

  const dismissPrompt = useCallback(() => {
    if (!prompt) return
    void dismissHostUpdateVersion(prompt.version).catch(error => {
      console.warn('[host-update] failed to persist dismissed version:', error)
    })
  }, [prompt])

  return {
    checkState,
    check,
    prompt,
    dismissPrompt,
  }
}
