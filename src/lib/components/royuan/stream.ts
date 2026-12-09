import { parseTravel, SLOTS, type RoyuanApi } from '../../protocol/royuan';

export type StreamStatus = 'starting' | 'streaming' | 'paused' | 'error';
const queues = new WeakMap<RoyuanApi, Promise<void>>();

function serial(api: RoyuanApi, op: () => Promise<void>) {
  // Leave-page cleanup must finish before the next page enables the same board's stream.
  const result = (queues.get(api) ?? Promise.resolve()).then(op, op);
  queues.set(
    api,
    result.catch(() => undefined),
  );
}

export function watchTravel(
  api: RoyuanApi,
  sample: (slot: number, travel: number) => void,
  status: (state: StreamStatus, error?: string) => void,
): () => void {
  let alive = true;
  let revision = 0;
  let unsubscribe: (() => void) | undefined;
  let enableAttempted = false;

  async function stop() {
    unsubscribe?.();
    unsubscribe = undefined;
    if (!enableAttempted) return;
    enableAttempted = false;
    await api.setTravelStream(false);
  }

  function refresh() {
    const id = ++revision;
    const wanted = alive && !document.hidden;
    if (alive) status(wanted ? 'starting' : 'paused');
    serial(api, async () => {
      try {
        await stop();
        if (!wanted || id !== revision || !alive) return;
        unsubscribe = await api.transport.listen((reportId, data) => {
          if (!alive || id !== revision || document.hidden) return;
          const r = parseTravel(reportId, data);
          if (r && r.slot < SLOTS) sample(r.slot, r.travel);
        });
        if (id !== revision || !alive) {
          await stop();
          return;
        }
        enableAttempted = true;
        await api.setTravelStream(true);
        if (id === revision && alive) status('streaming');
      } catch (error) {
        // An enable may have reached the board before its reply failed.
        await stop().catch(() => undefined);
        if (id === revision && alive) status('error', error instanceof Error ? error.message : String(error));
      }
    });
  }

  document.addEventListener('visibilitychange', refresh);
  refresh();
  return () => {
    alive = false;
    document.removeEventListener('visibilitychange', refresh);
    refresh();
  };
}
