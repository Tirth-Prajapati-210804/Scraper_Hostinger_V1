import { createContext, useContext } from "react";

export interface SidebarState {
  /** Desktop: narrow (icon-only) vs full-width sidebar. */
  collapsed: boolean;
  toggle: () => void;
  /** Mobile: whether the slide-in nav drawer is open. */
  mobileOpen: boolean;
  openMobile: () => void;
  closeMobile: () => void;
}

export const SidebarContext = createContext<SidebarState | null>(null);

export function useSidebar(): SidebarState {
  const ctx = useContext(SidebarContext);
  if (!ctx) {
    return {
      collapsed: false,
      toggle: () => {},
      mobileOpen: false,
      openMobile: () => {},
      closeMobile: () => {},
    };
  }
  return ctx;
}
