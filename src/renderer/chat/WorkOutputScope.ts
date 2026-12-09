import { createContext } from "react";
/** Same configuration revision used by the file workbench. Null disables reads. */
export const WorkOutputPermission = createContext<string | null>(null);
