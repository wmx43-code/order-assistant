// Orca src/renderer/src/lib/class-names.ts · MIT, Lovecast Inc. 2026.
import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

const twMerge = extendTailwindMerge({
  extend: { theme: { text: ['2xs', '3xs', 'chat-code', 'settings-detail'] } },
})
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
