import { Sparkles } from "lucide-react";
import { type RefObject, useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";

export interface SelectionCardPayload {
  selectedText: string;
  contextMd?: string | undefined;
  skillId?: string | undefined;
}

export interface SelectionCardPopoverProps {
  containerRef: RefObject<HTMLElement | null>;
  resolveContext?:
    | ((contextId: string) => { contextMd?: string; skillId?: string } | null)
    | undefined;
  onMakeCard: (payload: SelectionCardPayload) => void;
}

interface FloatingSelection {
  text: string;
  contextId: string | null;
  top: number;
  left: number;
}

const MIN_SELECTION_CHARS = 2;
const MAX_SELECTION_CHARS = 500;

function closestSelectable(node: Node | null, root: HTMLElement): HTMLElement | null {
  const el = node instanceof Element ? node : (node?.parentElement ?? null);
  if (!el || !root.contains(el)) return null;
  const match = el.closest<HTMLElement>('[data-card-selectable="true"]');
  return match && root.contains(match) ? match : null;
}

function isEditableElement(node: Node | null): boolean {
  const el = node instanceof Element ? node : (node?.parentElement ?? null);
  if (!el) return false;
  return Boolean(el.closest("input, textarea, select, [contenteditable='true']"));
}

/** Floating "Make Card" action pill when the learner highlights text inside tutor turns or readings. */
export function SelectionCardPopover({
  containerRef,
  resolveContext,
  onMakeCard,
}: SelectionCardPopoverProps) {
  const [selection, setSelection] = useState<FloatingSelection | null>(null);

  const measureSelection = useCallback(() => {
    const root = containerRef.current;
    if (!root) {
      setSelection(null);
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelection(null);
      return;
    }
    if (isEditableElement(sel.anchorNode) || isEditableElement(sel.focusNode)) {
      setSelection(null);
      return;
    }

    const range = sel.getRangeAt(0);
    const selectable =
      closestSelectable(range.commonAncestorContainer, root) ??
      closestSelectable(sel.anchorNode, root);
    if (!selectable) {
      setSelection(null);
      return;
    }

    const text = sel.toString().replace(/\s+/g, " ").trim();
    if (text.length < MIN_SELECTION_CHARS || text.length > MAX_SELECTION_CHARS) {
      setSelection(null);
      return;
    }

    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setSelection(null);
      return;
    }

    const coarsePointer =
      typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
    const pillHalfWidth = 84;
    const margin = 12;
    const left = Math.min(
      Math.max(rect.left + rect.width / 2, pillHalfWidth + margin),
      window.innerWidth - pillHalfWidth - margin,
    );

    // On touch devices, place below the selection when space permits so it doesn't collide with OS Copy/Look Up.
    const preferBelow = coarsePointer ? rect.bottom + 66 < window.innerHeight - 72 : rect.top < 120;
    const top = preferBelow
      ? Math.min(rect.bottom + 16, window.innerHeight - 124)
      : Math.max(rect.top - 52, 64);

    setSelection({
      text,
      contextId: selectable.dataset.cardContextId ?? null,
      top,
      left,
    });
  }, [containerRef]);

  useEffect(() => {
    let timer: number | null = null;
    const scheduleMeasure = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(measureSelection, 45);
    };
    const clearOnKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelection(null);
    };
    const handleScroll = () => setSelection(null);

    document.addEventListener("mouseup", scheduleMeasure);
    document.addEventListener("touchend", scheduleMeasure);
    document.addEventListener("keyup", scheduleMeasure);
    document.addEventListener("selectionchange", scheduleMeasure);
    document.addEventListener("keydown", clearOnKey);
    window.addEventListener("scroll", handleScroll, true);

    return () => {
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener("mouseup", scheduleMeasure);
      document.removeEventListener("touchend", scheduleMeasure);
      document.removeEventListener("keyup", scheduleMeasure);
      document.removeEventListener("selectionchange", scheduleMeasure);
      document.removeEventListener("keydown", clearOnKey);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [measureSelection]);

  if (!selection) return null;

  const handleClick = () => {
    const resolved =
      selection.contextId && resolveContext ? resolveContext(selection.contextId) : null;
    const payload: SelectionCardPayload = {
      selectedText: selection.text,
      ...(resolved?.contextMd ? { contextMd: resolved.contextMd } : {}),
      ...(resolved?.skillId ? { skillId: resolved.skillId } : {}),
    };
    window.getSelection()?.removeAllRanges();
    setSelection(null);
    onMakeCard(payload);
  };

  return createPortal(
    <div
      data-testid="selection-card-popover"
      style={{
        top: `${selection.top}px`,
        left: `${selection.left}px`,
        transform: "translateX(-50%)",
      }}
      className="fixed z-40"
    >
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={handleClick}
        className="btn-primary h-9 min-h-[38px] rounded-full px-3.5 text-xs shadow-lg ring-2 ring-[var(--bg-surface)]"
      >
        <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
        Make Card
      </button>
    </div>,
    document.body,
  );
}
