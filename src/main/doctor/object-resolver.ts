import type { AgentState } from '../../shared/agent.js';
import type { DoctorObjectEvidence, DoctorObjectSource } from '../../shared/doctor.js';

interface FeedbackIdentityOwner {
  readonly state: AgentState;
  readonly historyReferences: (kind: 'entries' | 'tool', ids: readonly string[]) => readonly string[] | null;
  readonly nativeReferences: (kind: 'messages' | 'tool' | 'entries', ids: readonly string[]) => readonly string[] | null;
  readonly runReference: (id: string) => string;
}
/** Renderer references are claims. Only references already owned by Main can confirm an anchor. */
export function resolveDoctorObjects(sources: readonly DoctorObjectSource[], owner: FeedbackIdentityOwner): readonly DoctorObjectEvidence[] {
  const messages = new Map<string, string | null>();
  const put = (map: Map<string, string | null>, id: string, reference: string | undefined) => {
    if (!reference) return;
    const prior = map.get(id);
    map.set(id, prior === undefined || prior === reference ? reference : null);
  };
  const parts = [...owner.state.turnParts, ...owner.state.carryoverParts, ...owner.state.turnGroups.flat()];
  const messageIds = new Set<string>();
  for (const part of parts) {
    if (part.type !== 'text' || !part.messageId) continue;
    messageIds.add(part.messageId); put(messages, part.messageId, part.diagnosticMessageRef);
  }
  const tools = new Map<string, string | null>();
  const toolIds = new Set<string>();
  for (const tool of owner.state.tools) {
    toolIds.add(tool.id); put(tools, tool.id, tool.diagnosticToolRef);
    for (const child of tool.subagentTools ?? []) { toolIds.add(child.id); put(tools, child.id, child.diagnosticToolRef); }
  }
  return sources.map(source => {
    let references: readonly string[] | null = null;
    if (source.source === 'history' && (source.kind === 'entries' || source.kind === 'tool')) {
      references = owner.historyReferences(source.kind, source.references);
    } else if (source.source === 'live') {
      if (source.kind === 'run' && source.references.length === 1 && source.references[0] === owner.state.runId)
        references = [owner.runReference(source.references[0])];
      if (source.kind === 'messages' || source.kind === 'tool') {
        const ids = source.kind === 'messages' ? messageIds : toolIds;
        if (source.references.every(id => ids.has(id))) {
          const map = source.kind === 'messages' ? messages : tools;
          const projected = source.references.map(id => map.get(id));
          references = projected.every((ref): ref is string => typeof ref === 'string')
            ? projected : owner.nativeReferences(source.kind, source.references);
        }
      }
    }
    // A forged producer-looking reference cannot override Main membership.
    if (source.diagnosticRefs) {
      const expected = references;
      if (!expected || source.diagnosticRefs.length !== expected.length || source.diagnosticRefs.some((ref, index) => ref !== expected[index]))
        references = null;
    }
    return { kind: source.kind, source: source.source, references: references ?? [], confirmed: references !== null };
  });
}
