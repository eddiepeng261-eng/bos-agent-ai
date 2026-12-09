/** Adapter using the bundled OMP session and agent hooks.
 * Queue prepared input before aborting the active loop. Native session drain
 * continues with the preserved context; only explicit Stop clears that queue.
 */
export function installMessageControl(session) {
  const agent = session.agent;
  const steer = agent.steer.bind(agent);
  const abort = session.abort.bind(session);
  let stopping = false;
  agent.setSteeringMode("all");
  agent.setInterruptMode("immediate");
  agent.steer = message => {
    const userInput = message.role === "user" && message.steering;
    const companion = message.role === "custom" && ["image-attachment", "video-attachment", "image-attachment-description"].includes(message.customType);
    if (!userInput && !companion) return steer(message);
    // A second click can arrive while the interrupted loop is unwinding or
    // native continuation is being scheduled. Its queued predecessor still
    // belongs to this run, even when isStreaming has briefly become false.
    // A yielded loop can still own background jobs/deliveries that will wake
    // the session. Use the session lifecycle, not just the current agent loop.
    if (stopping || (!session.isStreaming && !session.isRunActive && session.wakeSources === undefined && !agent.hasQueuedMessages()))
      throw new Error("The active turn has stopped");
    steer(message);
    if (userInput) agent.abort();
  };
  session.abort = async (...args) => {
    stopping = true;
    session.clearQueue({ forInterrupt: true });
    try { await abort(...args); }
    finally {
      session.clearQueue({ forInterrupt: true });
      stopping = false;
    }
  };
  return session;
}
