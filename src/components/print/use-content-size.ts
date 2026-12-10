"use client";

import * as React from "react";

export interface ContentSize {
  width: number;
  height: number;
}

/**
 * Watches an element's content box, for scaling a print preview to fit. A
 * callback ref, so it follows an element that mounts later, such as the
 * phone preview. Null until the element is laid out.
 */
export function useContentSize(): [
  (element: HTMLElement | null) => void,
  ContentSize | null,
] {
  const [element, setElement] = React.useState<HTMLElement | null>(null);
  const [size, setSize] = React.useState<ContentSize | null>(null);
  React.useEffect(() => {
    if (!element) return undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) {
        setSize({
          width: entry.contentRect.width,
          height: entry.contentRect.height,
        });
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, size];
}
