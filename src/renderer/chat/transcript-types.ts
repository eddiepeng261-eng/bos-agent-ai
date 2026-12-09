import type { ToolCardView as ToolCard } from "../../shared/agent";
import type { FileAttachment, FolderAttachment } from "../../shared/attachments";
import type { HistoryEntry } from "../../shared/workspace";
import type { GeneratedImageIdentity } from "../../shared/generated-image";
import type { DoctorObjectSource } from "../../shared/doctor";

/** Renderer transcript shapes preserve native identity independently of display keys. */
export type ChatSource =
  | {
      type: "entry";
      messageId?: string;
      responseId?: string;
      entry: HistoryEntry;
      active?: boolean;
      diagnosticSource?: DoctorObjectSource;
    }
  | {
      type: "thinking";
      sdkReadPositions?: readonly number[];
      key: string;
      text: string;
      timestamp?: string;
      messageId?: string;
      responseId?: string;
      active?: boolean;
    }
  | { type: "stream"; text: string; thinking: string; active?: boolean }
  | { type: "tool"; tool: ToolCard; generatedImages?: GeneratedImageIdentity[] }
  | { type: "break" }
  | { type: "turn-break" };

export type ChatBlock =
  | {
      type: "message";
      key: string;
      kind: string;
      referenceRanges?: HistoryEntry["referenceRanges"];
      text: string;
      thinking?: string;
      thinkingMs?: number;
      attachments?: FileAttachment[];
      folders?: FolderAttachment[];
      unavailableFolders?: string[];
      resourceDelivery?: HistoryEntry["resourceDelivery"];
      sdkSubagent?: HistoryEntry["sdkSubagent"];
      sdkTurnId?: string;
      sdkReadPositions?: readonly number[];
      sdkAttachments?: import("../../shared/sdk-media").SdkMedia[];
      sdkMedia?: import("../../shared/sdk-media").SdkMedia;
      timestamp?: string;
      messageId?: string;
      responseId?: string;
      streaming?: boolean;
      stopped?: boolean;
      diagnosticSource?: DoctorObjectSource;
    }
  | {
      type: "thinking";
      sdkReadPositions?: readonly number[];
      key: string;
      text: string;
      timestamp?: string;
      messageId?: string;
      responseId?: string;
      active?: boolean;
    }
  | { type: "tools"; tools: ToolCard[]; generatedImages?: GeneratedImageIdentity[] }
  | { type: "turn-break" };

export type AssistantPart =
  | {
      type: "text";
      key: string;
      text: string;
      timestamp?: string;
      messageId?: string;
      responseId?: string;
      diagnosticSource?: DoctorObjectSource;
    }
  | {
      type: "thinking";
      sdkReadPositions?: readonly number[];
      key: string;
      text: string;
      timestamp?: string;
      messageId?: string;
      responseId?: string;
      active?: boolean;
    }
  | { type: "tools"; key?: string; tools: ToolCard[] }
  /** Subagent SDK entries of this turn, rendered with the Task agent rows. */
  | {
      type: "agents";
      key?: string;
      entries: NonNullable<HistoryEntry["sdkSubagent"]>[];
    };
