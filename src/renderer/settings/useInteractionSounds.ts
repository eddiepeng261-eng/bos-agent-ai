import { useEffect, useRef } from "react";
import type { AgentStateStore } from "../agent/model";

/** Web Audio stays in Renderer. No notification permission or remote assets. */
export function useInteractionSounds(
  enabled: boolean,
  agentStore: AgentStateStore,
) {
  const context = useRef<AudioContext | null>(null);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  useEffect(() => {
    let active = true;
    function play(received: boolean) {
      if (!enabledRef.current) return;
      try {
        const audio = (context.current ??= new AudioContext());
        void audio
          .resume()
          .then(() => {
            if (!active || !enabledRef.current || audio.state !== "running") return;
            const oscillator = audio.createOscillator(),
              gain = audio.createGain();
            oscillator.type = "sine";
            oscillator.frequency.setValueAtTime(
              received ? 660 : 440,
              audio.currentTime,
            );
            gain.gain.setValueAtTime(0.035, audio.currentTime);
            gain.gain.exponentialRampToValueAtTime(
              0.001,
              audio.currentTime + 0.12,
            );
            oscillator.connect(gain);
            gain.connect(audio.destination);
            oscillator.start();
            oscillator.stop(audio.currentTime + 0.13);
            oscillator.onended = () => {
              oscillator.disconnect();
              gain.disconnect();
            };
          })
          .catch(() => {});
      } catch {
        /* Audio device unavailable; sending a message still succeeds. */
      }
    }
    // Baseline each store lifecycle without playing historical transitions.
    // Token changes do not update this field-only transition snapshot.
    const previous = new Map(
      Object.entries(agentStore.getState().agents).map(([id, state]) => [
        id,
        { busy: state.busy, runId: state.runId, status: state.status },
      ]),
    );
    const unsubscribe = agentStore.subscribe(({ agents }) => {
      for (const [id, state] of Object.entries(agents)) {
        const before = previous.get(id);
        if (
          before?.busy === state.busy &&
          before.runId === state.runId &&
          before.status === state.status
        ) continue;
        if (
          !before?.busy &&
          state.busy &&
          state.runId &&
          state.runId !== before?.runId
        ) play(false);
        if (before?.busy && !state.busy && state.status === "settled") play(true);
        previous.set(id, {
          busy: state.busy,
          runId: state.runId,
          status: state.status,
        });
      }
      for (const id of previous.keys())
        if (!agents[id]) previous.delete(id);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [agentStore]);
  useEffect(
    () => () => {
      void context.current?.close();
      context.current = null;
    },
    [],
  );
}
