// Recover a saved own-session transcript when this browser has no local copy.
// GET only. Never regenerate an answer and never overwrite an active stream.
import { bridgeHeaders, bridgeUrl } from '../../bridgeEnv.ts';
import { chatBuffers, chatHistory, workingUnits, type ChatMessage } from './state.ts';

const hasLiveOrSaved = (unit: string) =>
  workingUnits.has(unit) || !!chatHistory.get(unit)?.length || !!chatBuffers.get(unit);

export async function hydrateOwnChat(unit: string): Promise<void> {
  if (hasLiveOrSaved(unit)) return;
  try {
    const response = await fetch(
      bridgeUrl(`/api/own-sessions/chat?unit=${encodeURIComponent(unit)}`),
      {
        headers: bridgeHeaders(),
      },
    );
    if (!response.ok) return;
    const data = await response.json();
    if (data.unit !== unit || !Array.isArray(data.messages) || hasLiveOrSaved(unit)) return;
    const messages: ChatMessage[] = data.messages
      .filter(
        (m: { role?: unknown; content?: unknown }) =>
          (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string',
      )
      .map((m: { role: string; content: string; ts?: string }) => ({
        role: m.role === 'user' ? 'user' : 'agent',
        text: m.content,
        timestamp: m.ts ?? '',
      }));
    if (messages.length) chatHistory.set(unit, messages);
  } catch {
    // Offline, external or nonexistent session: retain the existing empty state.
  }
}
