import { Component, Fragment, type ErrorInfo, type ReactNode } from "react";
import { reportClientError } from "@/lib/report-client-error";

interface ErrorBoundaryProps {
  children: ReactNode;
  /**
   * When this value changes (the route path does), a crashed boundary clears itself, so navigating away from a
   * broken page shows the next page instead of the old error.
   */
  resetKey?: string;
  /** Fill the whole window (the app-level boundary) instead of the page area (the per-route boundary). */
  fullScreen?: boolean;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorId: string;
  /** Bumped by "Try again" so the children remount from scratch instead of re-rendering the crashed tree. */
  attempt: number;
}

function newErrorId(): string {
  return "ERR-" + Math.random().toString(36).substring(2, 11).toUpperCase();
}

/**
 * Catches render errors below it. The id is shown on screen for the user to quote, logged to the console with the
 * error and the component stack, and sent to the server log with them, so support can look the id up there.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = { hasError: false, errorId: "", attempt: 0 };

  public static getDerivedStateFromError(): Partial<ErrorBoundaryState> {
    return { hasError: true, errorId: newErrorId() };
  }

  public componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[${this.state.errorId}] ErrorBoundary caught an error:`, error, info.componentStack);
    reportClientError({ errorId: this.state.errorId, error, componentStack: info.componentStack });
  }

  public componentDidUpdate(prev: ErrorBoundaryProps) {
    if (this.state.hasError && prev.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  private retry = () => this.setState((s) => ({ hasError: false, attempt: s.attempt + 1 }));

  public render() {
    if (!this.state.hasError) {
      // The key makes "Try again" remount the subtree.
      return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>;
    }
    const { fullScreen } = this.props;
    return (
      <div className={`${fullScreen ? "min-h-dvh bg-slate-50 dark:bg-slate-950" : "min-h-[60dvh]"} flex items-center justify-center p-6`}>
        <div className="w-full max-w-md p-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-lg text-center space-y-4">
          <div className="h-12 w-12 rounded-full bg-red-100 dark:bg-red-950 text-red-700 dark:text-red-400 flex items-center justify-center mx-auto text-xl">
            ⚠️
          </div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-50 font-heading">Something went wrong.</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {fullScreen
              ? "An unexpected component crash occurred. Click reload below to refresh the page."
              : "This page hit an unexpected error. You can try again, switch to another page, or reload."}
          </p>
          <div className="text-xs font-mono text-slate-700 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 p-2.5 rounded select-all border border-slate-200 dark:border-slate-700">
            Error ID: {this.state.errorId}
          </div>
          <div className="flex gap-2">
            <button
              onClick={this.retry}
              className="flex-1 py-2 px-4 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground font-semibold text-sm transition-colors cursor-pointer"
            >
              Try Again
            </button>
            <button
              onClick={() => window.location.reload()}
              className="flex-1 py-2 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-slate-50 dark:hover:bg-slate-200 text-white dark:text-slate-900 font-semibold text-sm transition-colors cursor-pointer"
            >
              Reload Page
            </button>
          </div>
        </div>
      </div>
    );
  }
}
