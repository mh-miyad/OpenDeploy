import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export const HEADER_SLOT_ID = "header-slot";

// Pages put their own context (project switcher, environment switcher, view
// tabs) in the header row instead of a second bar. Ported from Dokploy
// v0.32.0 components/layouts/header.tsx (Apache-2.0).
export const HeaderSlot = ({ children }: { children: ReactNode }) => {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(document.getElementById(HEADER_SLOT_ID)), []);
  return slot ? createPortal(children, slot) : null;
};
