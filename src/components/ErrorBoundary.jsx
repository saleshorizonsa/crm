import React from "react";
import Icon from "./AppIcon";

// Catches a crash in the part of the screen it wraps, so one broken page or
// widget does not blank the whole app.
//
//   variant="app"    (default) the last line of defence around everything.
//   variant="page"   one page: shows a message in place of the page only, and
//                    clears itself when resetKey changes (the route), so moving
//                    to another page works again without a reload.
//   variant="silent" a side widget: on a crash it simply disappears.
//
// Every caught crash is written to the browser console with `name`, so it can
// be found later instead of vanishing.
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
    this.reset = this.reset.bind(this);
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    error.__ErrorBoundary = true;
    console.error(
      `[ErrorBoundary:${this.props?.name || this.props?.variant || "app"}]`,
      error,
      errorInfo?.componentStack || ""
    );
    window.__COMPONENT_ERROR__?.(error, errorInfo);
  }

  componentDidUpdate(prevProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.reset();
    }
  }

  reset() {
    this.setState({ hasError: false, error: null });
  }

  renderPage() {
    const message = this.state.error?.message || String(this.state.error || "");
    return (
      <div className="min-h-screen flex items-center justify-center bg-background p-6">
        <div className="max-w-md w-full bg-card border border-border rounded-xl shadow-sm p-6 text-center">
          <div className="flex justify-center mb-3">
            <Icon name="AlertTriangle" size={36} className="text-amber-500" />
          </div>
          <h1 className="text-lg font-semibold text-card-foreground">
            This page ran into a problem
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            The rest of the app is fine. Nothing you saved before this was lost.
          </p>
          <p className="text-sm text-muted-foreground mt-1" dir="rtl">
            حدثت مشكلة في هذه الصفحة. بقية التطبيق تعمل، ولم يُفقد أي شيء محفوظ.
          </p>
          {message && (
            <p className="mt-3 text-xs font-mono text-muted-foreground break-words bg-muted/50 rounded px-2 py-1">
              {message}
            </p>
          )}
          <div className="flex flex-wrap justify-center gap-2 mt-5">
            <button
              type="button"
              onClick={this.reset}
              className="px-3 py-1.5 text-sm rounded-md border border-border hover:bg-muted transition-colors"
            >
              Try again
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-3 py-1.5 text-sm rounded-md border border-border hover:bg-muted transition-colors"
            >
              Reload page
            </button>
            <button
              type="button"
              onClick={() => {
                window.location.href = "/";
              }}
              className="px-3 py-1.5 text-sm rounded-md bg-primary text-primary-foreground hover:opacity-90 transition-opacity"
            >
              Go to home
            </button>
          </div>
        </div>
      </div>
    );
  }

  renderApp() {
    return (
      <div className="min-h-screen flex items-center justify-center bg-neutral-50">
        <div className="text-center p-8 max-w-md">
          <div className="flex justify-center items-center mb-2">
            <svg xmlns="http://www.w3.org/2000/svg" width="42px" height="42px" viewBox="0 0 32 33" fill="none">
              <path d="M16 28.5C22.6274 28.5 28 23.1274 28 16.5C28 9.87258 22.6274 4.5 16 4.5C9.37258 4.5 4 9.87258 4 16.5C4 23.1274 9.37258 28.5 16 28.5Z" stroke="#343330" strokeWidth="2" strokeMiterlimit="10" />
              <path d="M11.5 15.5C12.3284 15.5 13 14.8284 13 14C13 13.1716 12.3284 12.5 11.5 12.5C10.6716 12.5 10 13.1716 10 14C10 14.8284 10.6716 15.5 11.5 15.5Z" fill="#343330" />
              <path d="M20.5 15.5C21.3284 15.5 22 14.8284 22 14C22 13.1716 21.3284 12.5 20.5 12.5C19.6716 12.5 19 13.1716 19 14C19 14.8284 19.6716 15.5 20.5 15.5Z" fill="#343330" />
              <path d="M21 22.5C19.9625 20.7062 18.2213 19.5 16 19.5C13.7787 19.5 12.0375 20.7062 11 22.5" stroke="#343330" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <div className="flex flex-col gap-1 text-center">
            <h1 className="text-2xl font-medium text-neutral-800">Something went wrong</h1>
            <p className="text-neutral-600 text-base w-8/12 mx-auto">We encountered an unexpected error while processing your request.</p>
          </div>
          <div className="flex justify-center items-center gap-2 mt-6">
            <button
              onClick={() => window.location.reload()}
              className="border border-neutral-300 hover:bg-neutral-100 text-neutral-700 font-medium py-2 px-4 rounded transition-colors duration-200"
            >
              Reload
            </button>
            <button
              onClick={() => {
                window.location.href = "/";
              }}
              className="bg-blue-500 hover:bg-blue-600 text-white font-medium py-2 px-4 rounded flex items-center gap-2 transition-colors duration-200 shadow-sm"
            >
              <Icon name="ArrowLeft" size={18} color="#fff" />
              Back
            </button>
          </div>
        </div>
      </div>
    );
  }

  render() {
    if (this.state?.hasError) {
      const variant = this.props?.variant || "app";
      if (variant === "silent") return null;
      if (variant === "page") return this.renderPage();
      return this.renderApp();
    }
    return this.props?.children;
  }
}

export default ErrorBoundary;
