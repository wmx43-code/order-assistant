// Adapted from Orca src/renderer/src/components/ui/button.tsx · MIT, Lovecast Inc. 2026.
import type { ComponentProps } from 'react'
import { cn } from '@/lib/class-names'

const variants = {
  'composer-primary':
    'bg-primary text-primary-foreground hover:bg-primary/90 disabled:bg-foreground/12 disabled:text-muted-foreground disabled:opacity-100',
  'ghost-muted':
    'text-muted-foreground hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50',
}
const sizes = { icon: 'size-7', 'icon-round': 'size-8 rounded-full' }
export function Button({
  variant = 'ghost-muted',
  size = 'icon',
  className,
  ...props
}: ComponentProps<'button'> & { variant?: keyof typeof variants; size?: keyof typeof sizes }) {
  return (
    <button
      type="button"
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(
        'inline-flex shrink-0 items-center justify-center gap-2 rounded-md cursor-pointer text-sm font-medium whitespace-nowrap transition-[color,background-color,opacity] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0',
        variants[variant],
        sizes[size],
        className,
      )}
      {...props}
    />
  )
}
