import { useCallback, useEffect, useReducer, type SetStateAction } from "react";
import { SIDEBAR_COLLAPSIBLE, SIDEBAR_COMPACT_QUERY } from "./sidebar-policy";

type Layout = { narrow: boolean; dockedOpen: boolean; drawerOpen: boolean };
type Action =
  | { type: "resize"; narrow: boolean }
  | { type: "open"; value: SetStateAction<boolean> }
  | { type: "navigate" };

function update(state: Layout, action: Action): Layout {
  if (action.type === "resize") {
    if (state.narrow === action.narrow) return state;
    // Opening the drawer is explicit; crossing a breakpoint must never cover
    // the conversation. Keep the user's docked preference for the return trip.
    return { ...state, narrow: action.narrow, drawerOpen: false };
  }
  if (action.type === "navigate") {
    return state.drawerOpen ? { ...state, drawerOpen: false } : state;
  }
  const key = state.narrow ? "drawerOpen" : "dockedOpen";
  const open =
    typeof action.value === "function"
      ? action.value(state[key])
      : action.value;
  return open === state[key] ? state : { ...state, [key]: open };
}

/** Viewport and navigation visibility are local UI state, independent of drafts. */
export function useResponsiveSidebar() {
  const [layout, dispatch] = useReducer(update, undefined, () => ({
    narrow:
      typeof window !== "undefined" &&
      window.matchMedia(SIDEBAR_COMPACT_QUERY).matches,
    dockedOpen: true,
    drawerOpen: false,
  }));
  useEffect(() => {
    const media = window.matchMedia(SIDEBAR_COMPACT_QUERY);
    const resize = () => dispatch({ type: "resize", narrow: media.matches });
    media.addEventListener("change", resize);
    resize();
    return () => media.removeEventListener("change", resize);
  }, []);
  const setSidebarOpen = useCallback((value: SetStateAction<boolean>) => {
    dispatch({ type: "open", value });
  }, []);
  const closeAfterNavigation = useCallback(
    () => dispatch({ type: "navigate" }),
    [],
  );
  return {
    narrow: layout.narrow,
    sidebarOpen:
      !SIDEBAR_COLLAPSIBLE ||
      (layout.narrow ? layout.drawerOpen : layout.dockedOpen),
    setSidebarOpen,
    closeAfterNavigation,
  };
}
