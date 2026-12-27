import { Component, type ErrorInfo, type ReactNode } from 'react'

type Props = {
  children: ReactNode
}

type State = {
  hasError: boolean
}

/**
 * App-level error boundary (#440). Catches render errors in any route
 * component and shows a minimal fallback with a path back to Home.
 *
 * Uses hardcoded English copy — if this boundary renders, the app state
 * is compromised and i18n reliability cannot be guaranteed.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false }

  static getDerivedStateFromError(): State {
    return { hasError: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Log for debugging — no user data, no secrets.
    console.error('ErrorBoundary caught:', error, info.componentStack)
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-cream p-6 text-center"
        >
          <h1 className="text-pixel-display text-ink">Something went wrong</h1>
          <p className="max-w-xs text-sm text-ink-muted">
            An unexpected error occurred. Your progress is saved on this device.
          </p>
          <a
            href="/"
            className="text-pixel-title px-frame px-drop motion-press inline-flex min-h-11 items-center justify-center bg-accent px-5 text-white hover:bg-accent-mid"
          >
            Back home
          </a>
        </div>
      )
    }
    return this.props.children
  }
}
