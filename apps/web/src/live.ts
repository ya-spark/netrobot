import type { ChatFile, JobEvent, JobStatus, Trail, TrailStep } from '@netro-runtime/contracts';

/** What is known of the job that a chat is busy with. */
export interface Live {
  jobId: string;
  trail: Trail;
  /** The answer so far. */
  text: string;
  files: ChatFile[];
  /** Since when the time of the trail goes on. */
  since: number;
  problem?: string;
  status?: JobStatus;
}

export const begin = (jobId: string, now: number): Live => ({
  jobId,
  trail: { steps: [], ms: 0 },
  text: '',
  files: [],
  since: now,
});

/** What it thought is one step for as long as nothing else comes between. */
function thought(steps: TrailStep[], text: string): TrailStep[] {
  const last = steps.at(-1);
  return last?.type === 'thinking'
    ? [...steps.slice(0, -1), { type: 'thinking', text: last.text + text }]
    : [...steps, { type: 'thinking', text }];
}

export function follow(live: Live, event: JobEvent, now: number): Live {
  switch (event.type) {
    case 'trail': {
      // This is everything up to now, also after the connection was lost.
      const { jobId, files } = live;
      return { jobId, files, trail: event.trail, text: event.text, since: now };
    }
    case 'text': {
      const { steps, ms } = live.trail;
      const begins = live.text === '';
      return {
        ...live,
        text: live.text + event.text,
        ...(begins && { trail: { steps, ms: ms + now - live.since } }),
      };
    }
    case 'thinking': {
      // It goes on, so what it said was not the answer yet.
      const said: TrailStep[] = live.text.trim() ? [{ type: 'text', text: live.text }] : [];
      const steps = thought([...live.trail.steps, ...said], event.text);
      return {
        ...live,
        text: '',
        trail: { ...live.trail, steps },
        ...(live.text !== '' && { since: now }),
      };
    }
    case 'file':
      return { ...live, files: [...live.files, event.file] };
    case 'error':
      return { ...live, problem: event.message };
    case 'ended':
      return { ...live, status: event.status };
    default:
      return live;
  }
}

/** The newest version of each file that a job wrote. */
export function writtenBy(files: ChatFile[], jobId: string | undefined): ChatFile[] {
  const newest = new Map<string, ChatFile>();
  if (!jobId) return [];
  for (const file of files) {
    if (file.jobId === jobId && file.version !== undefined) newest.set(file.name, file);
  }
  return [...newest.values()];
}
