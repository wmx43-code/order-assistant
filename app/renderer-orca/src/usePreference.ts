import { useEffect, useState } from 'react'

export function usePreference(key: string, fallback: boolean) {
  const storageKey = `orca-ui-${key}`
  const [value, setValue] = useState(() => (window.localStorage.getItem(storageKey) ?? String(fallback)) === 'true')
  useEffect(() => window.localStorage.setItem(storageKey, String(value)), [storageKey, value])
  return [value, setValue] as const
}
