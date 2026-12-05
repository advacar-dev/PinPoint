"use client";

import type React from "react";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "~/lib/utils";

interface Props {
  /** The rendered description (a server-rendered RichTextDisplay). */
  children: React.ReactNode;
}

const toggleClass =
  "rounded-sm text-[13px] leading-[21px] text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

// Show more's left padding: a space's width after text that ends short of the
// box's right edge, and the width of the fade over text it has to cover.
const GAP_PX = 4;
const FADE_PX = 24;

/** Where "… Show more" sits, relative to the description's box. */
interface Placement {
  left: number;
  top: number;
  /** The last shown line runs under it, so the text fades out beneath it. */
  fade: boolean;
  /** The shown text stops partway, so the control leads with "…". */
  ellipsis: boolean;
}

/** The rich-text elements whose end is a natural place for text to stop. */
const BLOCKS = "p, li, h1, h2, h3, h4, h5, h6, blockquote, pre";

const hasText = (node: Node): boolean => Boolean(node.textContent?.trim());

/** Whether `node` is the last text inside its paragraph, list item, or heading. */
function endsItsBlock(node: Node, root: HTMLElement): boolean {
  const block = node.parentElement?.closest(BLOCKS) ?? root;
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  walker.currentNode = node;
  for (let next = walker.nextNode(); next; next = walker.nextNode()) {
    if (hasText(next)) return false;
  }
  return true;
}

/**
 * The right end and vertical middle of the last line the clamp shows, from
 * the text's own line boxes, so it holds for rich text: a short last line (a
 * paragraph's or list item's end), a heading, a wrapped link. `endsBlock` says
 * that line ends its paragraph, list item, or heading, so nothing on it was
 * cut. Null when the browser can't report line boxes.
 */
function lastShownLine(
  el: HTMLElement
): { right: number; middle: number; endsBlock: boolean } | null {
  if (typeof Range === "undefined" || !("getClientRects" in Range.prototype)) {
    return null;
  }
  const shownBottom = el.getBoundingClientRect().top + el.clientHeight;
  const range = document.createRange();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const shown: { rect: DOMRect; node: Node; lastOfNode: boolean }[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!hasText(node)) continue;
    range.selectNodeContents(node);
    // Zero-width rects (collapsed whitespace) are not text on a line.
    const rects = [...range.getClientRects()].filter(({ width }) => width > 0);
    rects.forEach((rect, i) => {
      // A line the clamp hides starts at or below the box's bottom edge.
      if (rect.top + rect.height / 2 < shownBottom) {
        shown.push({ rect, node, lastOfNode: i === rects.length - 1 });
      }
    });
  }
  if (shown.length === 0) return null;
  const bottom = Math.max(...shown.map(({ rect }) => rect.bottom));
  const line = shown.filter(
    ({ rect }) => rect.bottom >= bottom - rect.height / 2
  );
  const top = Math.min(...line.map(({ rect }) => rect.top));
  const end = line.reduce((a, b) => (b.rect.right >= a.rect.right ? b : a));
  return {
    right: end.rect.right,
    middle: (top + bottom) / 2,
    endsBlock: end.lastOfNode && endsItsBlock(end.node, el),
  };
}

/**
 * A Collection's description in its header (spec collections-and-tags 4.7,
 * 4.12): clamped to three lines, or two below the md breakpoint. Longer
 * text ends its last shown line with an inline "… Show more", without the
 * "…" when that line ends its paragraph, list item, or heading; expanded, a
 * Show less under the text returns it to its clamped length. A link inside
 * the clamped text that takes keyboard focus shows the whole text, so focus
 * never lands on a hidden link; a pointer click on a shown link does not.
 * Show more and Show less are separate buttons, so the one that appears
 * takes focus from the one that was pressed.
 *
 * Overflow is measured on the element itself (scrollHeight vs clientHeight
 * while clamped), re-measured when its box resizes. That is a property of the
 * content, not viewport detection, so CSS can't answer it. Show more is then
 * placed at the end of the last shown line, covering the browser's own clamp
 * ellipsis; when that line runs to the box's edge, the text fades out under
 * it. Until it is placed it sits at the box's bottom-right.
 */
export function ClampedDescription({ children }: Props): React.JSX.Element {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);
  const ellipsisRef = useRef<HTMLSpanElement>(null);
  // The "… " lead's width, kept from a render that showed it (the first
  // always does), so a placement that drops it can still size one that adds
  // it back.
  const ellipsisWidth = useRef(0);
  // Set when a toggle is pressed, so the toggle that replaces it takes focus.
  const toggled = useRef(false);

  useEffect(() => {
    if (!toggled.current) return;
    toggled.current = false;
    toggleRef.current?.focus();
  }, [expanded]);

  useEffect(() => {
    // Measure only while clamped; expanded, the toggle must stay to collapse.
    const el = ref.current;
    if (!el || expanded) return;
    // A measure queued before Show more expanded the text (fonts.ready) must
    // not run on the expanded box, where nothing overflows.
    let active = true;
    const measure = (): void => {
      if (!active) return;
      const over = el.scrollHeight > el.clientHeight + 1;
      setOverflows(over);
      const button = toggleRef.current;
      const label = labelRef.current;
      // Show more renders once overflow is known; this effect re-runs then.
      if (!over) {
        setPlacement(null);
        return;
      }
      if (!button || !label) return;
      const line = lastShownLine(el);
      if (!line) {
        setPlacement(null);
        return;
      }
      if (ellipsisRef.current) {
        ellipsisWidth.current =
          ellipsisRef.current.getBoundingClientRect().width;
      }
      const box = el.getBoundingClientRect();
      const textWidth = label.getBoundingClientRect().width;
      const end = line.right - box.left;
      // A line that ends its paragraph, list item, or heading lost nothing,
      // so it takes a bare "Show more" — unless the control has to cover it.
      const bareFits = line.endsBlock && end + GAP_PX + textWidth <= box.width;
      const width = textWidth + ellipsisWidth.current;
      const fits = bareFits || end + GAP_PX + width <= box.width;
      setPlacement({
        left: fits ? end : box.width - FADE_PX - width,
        top: line.middle - box.top - button.offsetHeight / 2,
        fade: !fits,
        ellipsis: !bareFits,
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    // A web font that finishes loading after the first measure moves the
    // line ends without resizing the box.
    if ("fonts" in document) void document.fonts.ready.then(measure);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [expanded, children, overflows]);

  const fade = placement?.fade ?? true;

  return (
    <div
      className="group/description relative text-sm/[21px]"
      data-testid="collection-description"
    >
      <div
        id={id}
        ref={ref}
        className={cn(
          "text-foreground-secondary",
          !expanded &&
            "line-clamp-2 has-[a:focus-visible]:line-clamp-none md:line-clamp-3"
        )}
      >
        {children}
      </div>
      {overflows && !expanded ? (
        <button
          type="button"
          ref={toggleRef}
          aria-expanded={false}
          aria-controls={id}
          onClick={() => {
            toggled.current = true;
            setExpanded(true);
          }}
          style={
            placement ? { left: placement.left, top: placement.top } : undefined
          }
          className={cn(
            toggleClass,
            "absolute whitespace-nowrap group-has-[a:focus-visible]/description:hidden",
            !placement && "right-0 bottom-0",
            fade
              ? "bg-[linear-gradient(to_right,transparent,var(--color-background)_24px)] pl-6"
              : "bg-background pl-1"
          )}
        >
          {(placement?.ellipsis ?? true) ? (
            <span ref={ellipsisRef} aria-hidden="true">
              …{" "}
            </span>
          ) : null}
          <span ref={labelRef}>Show more</span>
        </button>
      ) : null}
      {overflows && expanded ? (
        <button
          type="button"
          ref={toggleRef}
          aria-expanded={true}
          aria-controls={id}
          onClick={() => {
            toggled.current = true;
            setExpanded(false);
          }}
          className={toggleClass}
        >
          Show less
        </button>
      ) : null}
    </div>
  );
}
