import type { ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { ErrorBoundary } from '@/components/ErrorBoundary'

/**
 * Reset the ErrorBoundary on route change (#440 review).
 * The `key` changes with the pathname, so React remounts the boundary
 * with fresh state. A transient error on one route does not trap the
 * user on the error screen after navigating away.
 *
 * Lives outside App.tsx so App.tsx stays free of pathname logic —
 * PwaPrompt owns its own play-route gating (#132).
 */
export function RouteErrorBoundary({ children }: { children: ReactNode }) {
  const location = useLocation()
  return (
    <ErrorBoundary key={location.pathname}>
      {children}
    </ErrorBoundary>
  )
}
