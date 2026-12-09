import { createContext } from "react";
import type { WorkActivityFocus } from "./work-activity-focus";

/** Presentation-only permission derived from the owning turn's runtime facts. */
export const ConversationActivity = createContext(true);

/** Undefined keeps shared Chat/standalone rendering unchanged; null is a quiet Work turn. */
export const ConversationActivityFocus = createContext<WorkActivityFocus | undefined>(undefined);
