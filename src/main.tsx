import { Component, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

interface ErrorBoundaryState {
  error: Error | null;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[UI ErrorBoundary]', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="h-screen w-screen bg-[#17191d] text-[#f3f4f6] flex flex-col items-center justify-center p-6 text-center select-text">
          <div className="max-w-md w-full rounded-xl bg-[#202329] border border-[#343a43] p-6 space-y-3 shadow-2xl">
            <h1 className="text-sm font-semibold text-[#f3f4f6]">RJSP Download Manager encountered a UI error</h1>
            <p className="text-xs text-[#9ca3af] break-words">
              {this.state.error.message || 'An unexpected rendering error occurred.'}
            </p>
            <div className="flex items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="h-8 px-4 rounded-lg bg-[#38bdf8] text-[#08121a] text-xs font-semibold hover:brightness-110 cursor-pointer"
              >
                Reload Interface
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <AppErrorBoundary>
    <App />
  </AppErrorBoundary>,
);
