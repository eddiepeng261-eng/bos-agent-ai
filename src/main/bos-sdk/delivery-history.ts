import type { SdkMessageView } from "./message-history";
import type { HistoryEntry } from "../../shared/workspace";
import type { SdkDeliveryMessage } from "../../shared/sdk-delivery-message";

export type DeliveryHistoryRow = {
  parent: string;
  thread: string;
  record: SdkDeliveryMessage;
};

/** A reading projection over visible SDK rows; it cannot restore missing media. */
export function mergeDeliveryHistory(
  entries: HistoryEntry[],
  deliveries: DeliveryHistoryRow[],
  rows: readonly SdkMessageView[],
): HistoryEntry[] {
  const sources = new Map(rows.map((row) => [row.id, row]));
  let result = [...entries];
  const claims = new Map<string, string>();
  for (const { parent, thread, record } of deliveries) {
    const owner = `${parent}\0${thread}\0${record.turn_id}\0${record.response_id}`;
    for (const file of record.files) {
      const previous = claims.get(file.message_id);
      claims.set(
        file.message_id,
        previous && previous !== owner ? "" : previous === "" ? "" : owner,
      );
    }
  }
  const seen = new Set<string>();
  for (const { parent, thread, record } of deliveries) {
    const owner = `${parent}\0${thread}\0${record.turn_id}\0${record.response_id}`;
    const signature = `${owner}\0${record.delivery_id}`;
    if (seen.has(signature)) continue;
    seen.add(signature);
    const files = record.files.flatMap((file) => {
      const source = sources.get(file.message_id);
      if (
        claims.get(file.message_id) !== owner ||
        source?.sender_id !== "10000" ||
        source.is_me === 1 ||
        source.status !== 0 ||
        String(source.thread_id ?? "0") !== thread
      )
        return [];
      const entry = result.find(
        (item) =>
          item.id === file.message_id &&
          item.kind === "assistant" &&
          item.sdkReplyTo === parent &&
          item.sdkMedia?.type === file.type,
      );
      return entry?.sdkMedia ? [entry] : [];
    });
    if (!files.length) continue;
    let target = result.find(
      (item) =>
        item.kind === "assistant" &&
        !item.sdkMedia &&
        item.sdkReplyTo === parent &&
        item.sdkThreadId === thread &&
        item.sdkTurnId === record.turn_id &&
        (item.sdkResponseId === record.response_id ||
          item.sdkResponseIds?.includes(record.response_id) ||
          (!item.text.trim() &&
            !item.sdkResponseId &&
            !item.sdkResponseIds?.length)),
    );
    if (!target) {
      // File-only replies still have a real delivery identity and need no invented body.
      const conflicting = result.some(
        (item) =>
          item.sdkTurnId === record.turn_id &&
          item.sdkReplyTo === parent &&
          item.text.trim(),
      );
      if (conflicting) continue;
      target = {
        id: `sdk-delivery:${record.delivery_id}`,
        parentId: null,
        kind: "assistant",
        text: "",
        label: "",
        timestamp: files[0].timestamp,
        depth: 0,
        sdkReplyTo: parent,
        sdkThreadId: thread,
        sdkTurnId: record.turn_id,
        sdkResponseId: record.response_id,
      };
      result.splice(result.indexOf(files[0]), 0, target);
    }
    const ids = new Set(files.map((file) => file.id));
    const media = [
      ...(target.sdkAttachments ?? []),
      ...files.map((file) => file.sdkMedia!),
    ];
    const attached = {
      ...target,
      ...(!target.sdkResponseId && !target.sdkResponseIds?.length ? {sdkResponseId: record.response_id} : {}),
      sdkAttachments: [
        ...new Map(media.map((item) => [item.messageId, item])).values(),
      ],
    };
    result = result
      .filter((item) => !ids.has(item.id))
      .map((item) => (item === target ? attached : item));
  }
  return result;
}
