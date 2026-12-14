/**
 * `useResource(path)`: load, loading state, error with Retry (frontend components). Plain `fetch`
 * through the API client and React state, as U1 does; no data library.
 */
import { useCallback, useEffect, useState } from 'react';
import { api } from './api.ts';

export interface Resource<T> {
  data: T | undefined;
  etag: string;
  error: unknown;
  loading: boolean;
  reload(): Promise<void>;
  /** Replace the data after a save, without a reload. */
  set(data: T, etag?: string): void;
}

export function useResource<T>(path: string | null): Resource<T> {
  const [state, setState] = useState<{ data?: T; etag: string; error?: unknown; loading: boolean }>(
    { etag: '', loading: path !== null },
  );
  const reload = useCallback(async () => {
    if (path === null) return;
    setState((s) => ({ ...s, loading: true, error: undefined }));
    try {
      const { data, etag } = await api.get<T>(path);
      setState({ data, etag, loading: false });
    } catch (error) {
      setState((s) => ({ ...s, error, loading: false }));
    }
  }, [path]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return {
    data: state.data,
    etag: state.etag,
    error: state.error,
    loading: state.loading,
    reload,
    set: (data, etag) => setState((s) => ({ ...s, data, etag: etag ?? s.etag })),
  };
}
