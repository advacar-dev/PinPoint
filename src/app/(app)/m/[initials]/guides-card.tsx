import type React from "react";
import { ExternalLink } from "lucide-react";
import type { GuideLink } from "~/lib/opdb/guides";

interface GuidesCardProps {
  guides: GuideLink[];
  /**
   * `hub` matches the scan hub's cards (11px label, 12px/16px padding);
   * `rail` matches the Info tab's rail cards (10px label, 16px padding).
   */
  variant: "hub" | "rail";
}

/**
 * Rules & guides card (spec rules-and-guides §3): one row per guide source the
 * machine has a link for, each opening its guide in a new tab. Renders nothing
 * when there are none (spec 3.6). Rows are 44px tall for touch, and 32px in the
 * Info tab's desktop rail.
 */
export function GuidesCard({
  guides,
  variant,
}: GuidesCardProps): React.JSX.Element | null {
  if (guides.length === 0) return null;

  const hub = variant === "hub";
  return (
    <section
      className={`rounded-xl border border-outline-variant bg-card ${hub ? "px-4 py-3" : "p-4"}`}
      aria-labelledby={`guides-heading-${variant}`}
      data-testid="guides-card"
    >
      <h2
        id={`guides-heading-${variant}`}
        className={`font-bold tracking-wider text-muted-foreground uppercase ${hub ? "text-[11px] leading-6" : "text-[10px] leading-4"}`}
      >
        Rules &amp; guides
      </h2>
      <ul className={hub ? undefined : "mt-3"}>
        {guides.map((guide) => (
          <li key={guide.name}>
            <a
              href={guide.href}
              target="_blank"
              rel="noopener noreferrer"
              className={`group flex min-h-11 items-center gap-1.5 text-sm font-medium text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${hub ? "" : "md:min-h-8"}`}
            >
              <span className="group-hover:underline">{guide.name}</span>
              <ExternalLink
                className="size-3.5 shrink-0"
                aria-hidden="true"
              />{" "}
              <span className="ml-auto text-xs font-normal text-muted-foreground">
                {guide.detail}
              </span>{" "}
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
