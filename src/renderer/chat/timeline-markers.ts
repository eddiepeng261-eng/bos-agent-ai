import type { SdkWorkTimelineMarker } from "../../shared/sdk-work-timeline";
import type { ChatItem } from "./assistant-turns";

type Marker = {key: string; question: string; reply: string; unavailable?: boolean};

export function timelineMarkers(
  items: readonly ChatItem[],
  index: readonly SdkWorkTimelineMarker[] | undefined,
  historical: boolean,
  height: number,
) {
  const loaded: Marker[] = [];
  let current: Marker | undefined;
  for (const item of items) {
    if (item.type === "message" && item.kind === "user") {
      current = {key: item.key, question: item.text.trim(), reply: ""};
      loaded.push(current);
    } else if (current && item.type === "assistant") {
      current.reply = item.parts.flatMap(part => part.type === "text" ? [part.text] : []).filter(Boolean).join("\n\n").trim();
      current = undefined;
    }
  }
  const asMarker = ({id, position}: SdkWorkTimelineMarker): Marker => ({
    key: id, question: "", reply: "", unavailable: position === null || position <= 0,
  });
  let markers = loaded;
  if (index?.length) {
    const byId = new Map(loaded.map(marker => [marker.key, marker]));
    if (historical) {
      markers = index.map(marker => byId.get(marker.id) ?? asMarker(marker));
    } else {
      // The currently loaded suffix owns the latest visible questions.
      const firstLoaded = index.findIndex(marker => byId.has(marker.id));
      markers = [...(firstLoaded < 0 ? index : index.slice(0, firstLoaded)).map(asMarker), ...loaded];
    }
  }
  const spacing = markers.length > 1 ? Math.min(11, height / (markers.length - 1)) : 0;
  const start = (height - Math.max(0, markers.length - 1) * spacing) / 2;
  return markers.map((marker, rank) => ({...marker, top: start + rank * spacing}));
}
