import { useCallback, useEffect, useRef, useState } from 'react';
import { words } from './words.js';

/** Calls the server. A refusal comes back as an error with words for the user. */
export async function call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    ...(body !== undefined && {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  }).catch(() => {
    throw new Error(words.unreachable);
  });
  const reply = (await response.json().catch(() => ({}))) as T & { message?: string };
  if (!response.ok) throw new Error(reply.message ?? words.failed);
  return reply;
}

export async function upload(file: File): Promise<{ id: string; name: string }> {
  const query = new URLSearchParams({ name: file.name, type: file.type });
  const response = await fetch(`/api/files?${query}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: file,
  });
  const reply = (await response.json()) as { id: string; name: string; message?: string };
  if (!response.ok) throw new Error(reply.message ?? words.failed);
  return reply;
}

/** Loads something, and again when asked or every so often. */
export function useLoaded<T>(path: string | undefined, every?: number) {
  const [value, setValue] = useState<{ path: string; value: T }>();
  const [problem, setProblem] = useState<string>();
  const asked = useRef(0);
  const shown = useRef(0);
  const reload = useCallback(async () => {
    if (path === undefined) return;
    const turn = ++asked.current;
    // An answer that took longer than a later one is old news.
    const isOld = () => turn < shown.current;
    try {
      const value = await call<T>(path);
      if (isOld()) return;
      shown.current = turn;
      setValue({ path, value });
      setProblem(undefined);
    } catch (error) {
      if (!isOld()) setProblem((error as Error).message);
    }
  }, [path]);
  useEffect(() => {
    void reload();
    if (every === undefined) return;
    const timer = setInterval(() => void reload(), every);
    return () => clearInterval(timer);
  }, [reload, every]);
  // What was loaded for another address is not shown for this one.
  return { value: value?.path === path ? value?.value : undefined, problem, reload };
}
