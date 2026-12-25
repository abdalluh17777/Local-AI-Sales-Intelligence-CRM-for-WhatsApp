import { Component, type ErrorInfo, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ar } from "@/lib/i18n/ar";

/** Fallback card shown when a screen crashes; the shell (sidebar, top bar) stays usable. */
export function ErrorFallback({ onReset }: { onReset?: () => void }) {
  return (
    <div role="alert" className="mx-auto mt-12 flex max-w-lg flex-col items-center gap-3 rounded-xl border bg-card p-8 text-center">
      <span className="flex size-12 items-center justify-center rounded-full bg-bad-soft text-bad">
        <TriangleAlert className="size-6" aria-hidden />
      </span>
      <h2 className="text-section font-semibold">{ar.errors.boundaryTitle}</h2>
      <p className="text-sm text-muted-foreground">{ar.errors.boundaryBody}</p>
      <div className="mt-2 flex gap-2">
        {onReset ? (
          <Button variant="outline" onClick={onReset}>
            {ar.common.retry}
          </Button>
        ) : null}
        <Button onClick={() => window.location.reload()}>{ar.errors.reload}</Button>
      </div>
    </div>
  );
}

interface ErrorBoundaryProps {
  children: ReactNode;
  fallback?: ReactNode;
  /** Changing this value resets the boundary (e.g. the current pathname). */
  resetKey?: unknown;
}

interface ErrorBoundaryState {
  error: Error | null;
  resetKey: unknown;
}

/** Catches render errors below it. Route-level errors are handled by RouteError (router errorElement). */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error };
  }

  static getDerivedStateFromProps(props: ErrorBoundaryProps, state: ErrorBoundaryState): Partial<ErrorBoundaryState> | null {
    if (props.resetKey !== state.resetKey) return { error: null, resetKey: props.resetKey };
    return null;
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("UI error", error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return this.props.fallback ?? <ErrorFallback onReset={() => this.setState({ error: null })} />;
    }
    return this.props.children;
  }
}
