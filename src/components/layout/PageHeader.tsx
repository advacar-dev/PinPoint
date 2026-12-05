import type React from "react";
import { cn } from "~/lib/utils";

interface PageHeaderProps {
  /**
   * Title content. Pass a string for the default `<h1 className="text-balance text-3xl font-bold tracking-tight">` treatment,
   * or a React node for full control (e.g., to embed an editable title component). When passing a node, the consumer is
   * responsible for the heading element and matching typography. Passing `null` or `undefined` renders no heading element.
   */
  title: React.ReactNode;
  titleAdornment?: React.ReactNode;
  /** One muted line under the title, such as a settings tag's set count. */
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  /**
   * The page's PageActions (design-bible §26), placed in the title row so
   * they lose labels and fold into the room beside the title.
   */
  pageActions?: React.ReactNode;
  className?: string;
}

export function PageHeader({
  title,
  titleAdornment,
  subtitle,
  actions,
  pageActions,
  className,
}: PageHeaderProps): React.JSX.Element {
  return (
    <div className={cn("border-b border-outline-variant pb-2", className)}>
      {/* Top-aligned, so the actions stay level with the title's first line
          when a long title wraps. */}
      <div className="flex items-start justify-between gap-3 max-md:min-h-11">
        {/* The title takes the width it needs before the actions do, and
            wraps between words, never inside one. Its line is as tall as
            the page action buttons: 44px below md, 36px above. */}
        <div className="flex min-w-0 flex-[0_1_auto] flex-col items-start gap-1">
          <div className="flex max-w-full flex-wrap items-center gap-3">
            {typeof title === "string" ? (
              <h1 className="min-w-0 text-balance text-3xl font-bold tracking-tight break-words max-md:leading-11">
                {title}
              </h1>
            ) : (
              title
            )}
            {titleAdornment}
          </div>
          {subtitle != null ? (
            // mt-0 cancels the base `p` margin, so the column gap alone sets
            // the space under the title.
            <p className="mt-0 text-sm text-muted-foreground">{subtitle}</p>
          ) : null}
        </div>
        {actions != null && (
          <div className="flex items-center gap-3">{actions}</div>
        )}
        {/* PageActions sits in the row itself and takes its free width, so
            it can measure the room it has and fold (design-bible §26.2). */}
        {pageActions}
      </div>
    </div>
  );
}
