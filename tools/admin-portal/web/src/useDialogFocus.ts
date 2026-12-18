import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"]):not([disabled])',
].join(", ");

const dialogStack: symbol[] = [];

function canFocus(el: HTMLElement | null | undefined): el is HTMLElement {
  return Boolean(
    el &&
    el.isConnected &&
    !el.hasAttribute("disabled") &&
    el.getAttribute("aria-disabled") !== "true" &&
    el.getClientRects().length > 0,
  );
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  ).filter((el) => el.getAttribute("aria-hidden") !== "true" && canFocus(el));
}

/**
 * Manages accessible dialog focus: tracks topmost dialog stack, captures
 * trigger focus on open, moves focus inside the dialog, traps Tab/Shift+Tab
 * within it, handles Escape, and restores focus safely on close.
 */
export function useDialogFocus(options: {
  open: boolean;
  containerRef: RefObject<HTMLElement | null>;
  initialFocusRef?: RefObject<HTMLElement | null>;
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  onEscape?: () => void;
}) {
  const { open, containerRef, initialFocusRef, fallbackFocusRef, onEscape } =
    options;
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;

  useEffect(() => {
    if (!open) return;
    const token = Symbol("dialog");
    dialogStack.push(token);
    const previousFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const rafId = window.requestAnimationFrame(() => {
      const container = containerRef.current;
      if (!container) return;
      const target = canFocus(initialFocusRef?.current)
        ? initialFocusRef.current
        : (getFocusableElements(container)[0] ?? container);
      target.focus();
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (dialogStack[dialogStack.length - 1] !== token) return;
      if (e.key === "Escape") {
        if (e.defaultPrevented) return;
        onEscapeRef.current?.();
        return;
      }
      if (e.key !== "Tab") return;
      const container = containerRef.current;
      if (!container) return;
      const focusable = getFocusableElements(container);
      if (focusable.length === 0) {
        e.preventDefault();
        container.focus();
        return;
      }
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement;
      if (e.shiftKey) {
        if (active === first || !container.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last || !container.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.cancelAnimationFrame(rafId);
      document.removeEventListener("keydown", handleKeyDown);
      const idx = dialogStack.lastIndexOf(token);
      if (idx >= 0) dialogStack.splice(idx, 1);

      if (canFocus(previousFocus)) {
        previousFocus.focus();
      } else if (canFocus(fallbackFocusRef?.current)) {
        fallbackFocusRef.current.focus();
      } else {
        const main = document.getElementById("main-content");
        if (main instanceof HTMLElement && main.isConnected) {
          main.focus();
        }
      }
    };
  }, [open, containerRef, initialFocusRef, fallbackFocusRef]);
}
