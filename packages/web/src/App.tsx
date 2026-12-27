import type { HealthResponse } from '@my-context/shared';
import { useEffect, useState } from 'react';

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; data: HealthResponse }
  | { kind: 'error'; message: string };

export function App() {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });

  useEffect(() => {
    let active = true;
    fetch('/healthz')
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        return (await res.json()) as HealthResponse;
      })
      .then((data) => {
        if (active) {
          setState({ kind: 'ready', data });
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setState({
            kind: 'error',
            message: err instanceof Error ? err.message : 'Failed to load health status',
          });
        }
      });

    return () => {
      active = false;
    };
  }, []);

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center px-6 py-12">
      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 shadow-sm">
        <p className="text-xs font-medium tracking-wider text-slate-400 uppercase">my-context</p>
        <h1 className="mt-1 text-2xl font-semibold text-slate-50">Personal Context Hub</h1>
        <p className="mt-2 text-sm text-slate-400">
          Server health status from <code className="text-slate-200">/healthz</code>
        </p>

        <div className="mt-6 rounded-lg border border-slate-800 bg-slate-950/60 p-4 text-sm">
          {state.kind === 'loading' && <p className="text-slate-400">Checking server status...</p>}
          {state.kind === 'error' && (
            <p className="text-rose-400">Unable to reach server: {state.message}</p>
          )}
          {state.kind === 'ready' && (
            <dl className="grid grid-cols-3 gap-4">
              <div>
                <dt className="text-xs text-slate-400">Status</dt>
                <dd className="mt-1 font-mono font-medium text-emerald-400">{state.data.status}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-400">Database</dt>
                <dd className="mt-1 font-mono font-medium text-emerald-400">{state.data.db}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-400">Uptime</dt>
                <dd className="mt-1 font-mono font-medium text-slate-200">
                  {state.data.uptimeSec}s
                </dd>
              </div>
            </dl>
          )}
        </div>
      </section>
    </main>
  );
}
