import type React from "react";
import {
  PRIORITY_CONFIG,
  SEVERITY_CONFIG,
  STATUS_CONFIG,
} from "~/lib/issues/status";
import type { PrintSettings } from "~/lib/issues/print/settings";
import {
  omitsMachine,
  shortDay,
  showsCreatedDate,
  statusMark,
  type PrintIssue,
  type PrintSection,
  type StatusMark,
} from "~/lib/issues/print/sheets";
import type { FilterPart } from "./print-filters";

/** Status group marks (issues-list 9.27): ring, filled circle, diamond. */
const MARKS: Record<StatusMark, string> = {
  new: "○",
  in_progress: "●",
  closed: "◆",
};

export interface SheetHeaderProps {
  /** Above the title: the list's kind, or its name when pages are split. */
  kicker: string | null;
  title: string;
  count: number;
  filters: readonly FilterPart[];
  order: readonly { name: string; value: string }[];
}

function issueCount(count: number): string {
  return `${count} ${count === 1 ? "issue" : "issues"}`;
}

function PartLine({
  parts,
}: {
  parts: readonly { name: string; value: string }[];
}): React.JSX.Element | null {
  if (parts.length === 0) return null;
  return (
    <p className="issue-sheet__parts">
      {parts.map((part) => (
        <span key={part.name}>
          <b>{part.name}:</b> {part.value}
        </span>
      ))}
    </p>
  );
}

/**
 * Where a list or a split starts (issues-list 9.22, 9.23): its name, the
 * count, and one line each for the filters and the order it prints in.
 */
export function SheetHeader({
  kicker,
  title,
  count,
  filters,
  order,
}: SheetHeaderProps): React.JSX.Element {
  return (
    <header className="issue-sheet__header">
      {kicker ? <p className="issue-sheet__kicker">{kicker}</p> : null}
      <div className="issue-sheet__title-row">
        <h2 className="issue-sheet__title">{title}</h2>
        <span className="issue-sheet__count">{issueCount(count)}</span>
      </div>
      <PartLine parts={filters} />
      <PartLine parts={order} />
    </header>
  );
}

function IssueRow({
  issue,
  settings,
  now,
}: {
  issue: PrintIssue;
  settings: PrintSettings;
  now: Date;
}): React.JSX.Element {
  const created = showsCreatedDate(settings);
  const date = created
    ? `Created ${shortDay(issue.createdAt, now)}`
    : `Updated ${shortDay(issue.updatedAt, now)}`;
  const describe = settings.description && issue.description.length > 0;
  return (
    <tr className="issue-sheet__row">
      <td className="issue-sheet__tick">
        <span aria-hidden="true" />
      </td>
      <td className="issue-sheet__id">{issue.id}</td>
      <td className="issue-sheet__main">
        <div className="issue-sheet__issue-title">{issue.title}</div>
        <div className="issue-sheet__meta">
          {omitsMachine(settings) ? null : `${issue.machine} · `}
          <span className={`issue-sheet__sev--${issue.severity}`}>
            {SEVERITY_CONFIG[issue.severity].label}
          </span>
          {" · "}
          <span aria-hidden="true">{MARKS[statusMark(issue.status)]} </span>
          {STATUS_CONFIG[issue.status].label}
          {` · ${PRIORITY_CONFIG[issue.priority].label} priority · ${date}`}
        </div>
        {describe && settings.notes ? (
          <div className="issue-sheet__desc">{issue.description}</div>
        ) : null}
      </td>
      {settings.description && !settings.notes ? (
        <td className="issue-sheet__desc">
          {describe ? issue.description : null}
        </td>
      ) : null}
      {settings.notes ? (
        <td className="issue-sheet__notes">
          <span>Notes</span>
        </td>
      ) : null}
    </tr>
  );
}

/**
 * One group of rows (issues-list 9.24–9.30). The heading sits in the
 * table's head, so the browser repeats it on every page the group runs onto.
 */
export function SheetGroup({
  section,
  count,
  settings,
  idWidth,
  now,
}: {
  section: PrintSection;
  /** The whole group's count, which a preview page's part may not show. */
  count: number;
  settings: PrintSettings;
  /** The longest Issue ID in characters, so ID columns line up. */
  idWidth: number;
  now: Date;
}): React.JSX.Element {
  const columns = 3 + (settings.notes || settings.description ? 1 : 0);
  return (
    <table className="issue-sheet__group">
      <colgroup>
        <col style={{ width: "24px" }} />
        <col style={{ width: `${idWidth + 2}ch` }} />
        <col />
        {settings.notes ? (
          <col style={{ width: "2.2in" }} />
        ) : settings.description ? (
          <col style={{ width: "2.9in" }} />
        ) : null}
      </colgroup>
      {section.heading ? (
        <thead>
          <tr>
            <th colSpan={columns} scope="colgroup">
              <span className="issue-sheet__group-name">{section.heading}</span>
              <span className="issue-sheet__group-count">
                {issueCount(count)}
              </span>
            </th>
          </tr>
        </thead>
      ) : null}
      <tbody>
        {section.issues.map((issue) => (
          <IssueRow
            key={issue.id}
            issue={issue}
            settings={settings}
            now={now}
          />
        ))}
      </tbody>
    </table>
  );
}

/** The footer's two halves (issues-list 9.31). */
export interface SheetFooterText {
  printed: string;
  address: string;
}

/**
 * The browser's page footer (issues-list 9.31): the print time, the list's
 * address, and the page number, in the page's bottom margin so it repeats
 * on every page.
 */
export function PageFooterStyle({
  footer,
}: {
  footer: SheetFooterText;
}): React.JSX.Element {
  const quote = (text: string): string =>
    `"${text
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/[\n\r]/g, " ")}"`;
  const css = `@page{@bottom-left{content:${quote(footer.printed)};font:9pt Inter,system-ui,sans-serif;color:#000}@bottom-right{content:${quote(`${footer.address} · Page `)} counter(page) " of " counter(pages);font:9pt Inter,system-ui,sans-serif;color:#000}}`;
  return <style>{css}</style>;
}
