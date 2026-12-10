import type React from "react";

/**
 * What kind of tag type a group is, as muted text after its name (spec
 * collections-and-tags 7.8, 7.10): "Automatic", "Single choice", or
 * "Multiple choice". It reads in sentence case inside uppercase headings.
 */
export function TagTypeMarker({ label }: { label: string }): React.JSX.Element {
  return (
    <span className="font-normal normal-case tracking-normal text-muted-foreground">
      <span aria-hidden="true">· </span>
      {label}
    </span>
  );
}
