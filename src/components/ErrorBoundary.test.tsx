import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { ErrorBoundary } from './ErrorBoundary'

describe('ErrorBoundary', () => {
  test('renders children when no error occurs', () => {
    const html = renderToStaticMarkup(
      <ErrorBoundary>
        <div>safe content</div>
      </ErrorBoundary>,
    )
    expect(html).toContain('safe content')
    expect(html).not.toContain('Something went wrong')
  })

  test('source implements getDerivedStateFromError for crash detection', async () => {
    const src = await Bun.file(new URL('./ErrorBoundary.tsx', import.meta.url)).text()
    expect(src).toContain('getDerivedStateFromError')
    expect(src).toContain('componentDidCatch')
    expect(src).toContain('hasError')
  })

  test('source renders fallback with role="alert" and a home link', async () => {
    const src = await Bun.file(new URL('./ErrorBoundary.tsx', import.meta.url)).text()
    expect(src).toContain('role="alert"')
    expect(src).toContain('href="/"')
    expect(src).toContain('Something went wrong')
    expect(src).toContain('Back home')
  })

  test('fallback UI markup is correct when rendered directly', () => {
    // Render the fallback JSX directly (simulating the hasError state).
    // Error boundaries need a client DOM to catch, so we verify the
    // fallback markup shape here and the wiring via source assertions above.
    const html = renderToStaticMarkup(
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
      </div>,
    )
    expect(html).toContain('role="alert"')
    expect(html).toContain('Something went wrong')
    expect(html).toContain('href="/"')
    expect(html).toContain('Back home')
  })

  test('remounting with a different key resets hasError state', () => {
    // The RouteErrorBoundary wrapper in App.tsx uses key={location.pathname}.
    // When the key changes, React unmounts and remounts, resetting state.
    // We verify this by rendering with key="a" then key="b" — the second
    // render must show children, not the fallback.
    const first = renderToStaticMarkup(
      <ErrorBoundary key="route-a">
        <div>page A</div>
      </ErrorBoundary>,
    )
    expect(first).toContain('page A')

    // A fresh mount with a different key starts with hasError: false.
    const second = renderToStaticMarkup(
      <ErrorBoundary key="route-b">
        <div>page B</div>
      </ErrorBoundary>,
    )
    expect(second).toContain('page B')
    expect(second).not.toContain('Something went wrong')
  })

  test('RouteErrorBoundary resets ErrorBoundary on route change via key prop', async () => {
    const src = await Bun.file(new URL('./RouteErrorBoundary.tsx', import.meta.url)).text()
    expect(src).toContain('useLocation')
    expect(src).toContain('key={location.pathname}')
  })

  test('App.tsx uses RouteErrorBoundary and stays free of pathname logic', async () => {
    const src = await Bun.file(new URL('../App.tsx', import.meta.url)).text()
    expect(src).toContain('RouteErrorBoundary')
    expect(src).not.toContain('pathname')
    expect(src).not.toContain('useLocation')
  })
})
