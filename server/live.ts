// Things the UI wants to see as they happen but that are not worth keeping: command output as it streams.
type LiveListener = (message: { channel: string; cell_id?: string; data: unknown }) => void;
const liveListeners = new Set<LiveListener>();
export function onLive(listener: LiveListener): () => void {
  liveListeners.add(listener);
  return () => liveListeners.delete(listener);
}
export function publish(channel: string, data: unknown, cellId?: string): void {
  for (const listener of liveListeners) { try { listener({ channel, cell_id: cellId, data }); } catch { /* keep going */ } }
}
