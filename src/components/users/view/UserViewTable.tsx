"use client";

import * as React from "react";
import Link from "next/link";
import { Eye, EyeOff } from "lucide-react";
import {
  ListTable,
  type ListSortModel,
  type ListTableColumn,
} from "~/components/list-view";
import { PersonHoverCard } from "~/components/people/PersonHoverCard";
import { Avatar, AvatarFallback, AvatarImage } from "~/components/ui/avatar";
import { Button } from "~/components/ui/button";
import { CopyButton } from "~/components/ui/copy-button";
import { formatCompactAgeAgo, formatDate, formatMonthYear } from "~/lib/dates";
import { ownerMachinesHref } from "~/lib/machines/links";
import { USER_ROLE_STYLES, USER_STATUS_STYLES } from "~/lib/users/view/config";
import { cn } from "~/lib/utils";
import type { UserViewRow } from "~/lib/types";
import { UserRowActions } from "./UserRowActions";

/** A muted dash for a value a person does not have (users-list §3.6–§3.9). */
function Dash({ label }: { label: string }): React.JSX.Element {
  return (
    <span className="text-muted-foreground">
      <span aria-hidden="true">—</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** An Invited person's avatar has a dashed outline (users-list §3.2). */
function UserAvatar({
  row,
  className,
}: {
  row: UserViewRow;
  className?: string;
}): React.JSX.Element {
  const invited = row.status === "invited";
  return (
    <Avatar
      className={cn(
        "shrink-0",
        invited && "border border-dashed border-muted-foreground",
        className
      )}
    >
      {row.avatarUrl ? <AvatarImage src={row.avatarUrl} alt="" /> : null}
      <AvatarFallback
        className={cn(
          "text-xs font-semibold",
          invited ? "bg-transparent text-muted-foreground" : undefined
        )}
      >
        {row.name.charAt(0).toUpperCase()}
      </AvatarFallback>
    </Avatar>
  );
}

function YouTag(): React.JSX.Element {
  return <span className="shrink-0 text-muted-foreground">(you)</span>;
}

/** Status: "Active", or "Invited" with when it was sent (users-list §3.5). */
function statusText(row: UserViewRow): string {
  if (row.status === "active") return USER_STATUS_STYLES.active.label;
  return row.inviteSentAt
    ? `Invited · sent ${formatDate(row.inviteSentAt)}`
    : USER_STATUS_STYLES.invited.label;
}

/** The machine count as a link to Machines filtered to the owner (§3.6). */
function MachineCount({
  row,
  long = false,
}: {
  row: UserViewRow;
  /** Spells out "machines", as phone rows do. */
  long?: boolean;
}): React.JSX.Element {
  if (row.machineCount === 0) return <Dash label="No machines" />;
  const noun = row.machineCount === 1 ? "machine" : "machines";
  return (
    <Link
      href={ownerMachinesHref(row.id)}
      aria-label={`${row.machineCount} ${noun} owned by ${row.name}`}
      className="font-medium text-primary tabular-nums underline-offset-4 hover:underline focus-visible:underline"
    >
      {row.machineCount}
      {/* Phone rows spell out the noun where there is room for it. */}
      {long ? <span className="max-[379px]:hidden"> {noun}</span> : null}
    </Link>
  );
}

/**
 * A line's email: hidden behind Show, then shown with Copy and Hide
 * (users-list §3.7). The state is the line's own and is not remembered.
 */
function EmailCell({ row }: { row: UserViewRow }): React.JSX.Element {
  const [shown, setShown] = React.useState(false);
  if (!shown) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="-ml-2.5 h-8 text-muted-foreground"
        aria-label={`Show ${row.name}'s email`}
        onClick={() => setShown(true)}
      >
        <Eye aria-hidden="true" className="size-4" />
        Show
      </Button>
    );
  }
  return (
    <span className="inline-flex max-w-full items-center gap-0.5">
      <span className="truncate">{row.email}</span>
      <CopyButton
        value={row.email}
        aria-label={`Copy ${row.name}'s email`}
        className="z-auto"
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="text-muted-foreground"
        aria-label={`Hide ${row.name}'s email`}
        onClick={() => setShown(false)}
      >
        <EyeOff aria-hidden="true" className="size-4" />
      </Button>
    </span>
  );
}

function userColumns(viewerId: string): ListTableColumn<UserViewRow>[] {
  return [
    {
      key: "user",
      header: "User",
      sortField: "lastName",
      cell: (row) => (
        <span className="flex min-w-0 items-center gap-2.5">
          <UserAvatar row={row} className="size-8" />
          {row.status === "active" ? (
            <PersonHoverCard
              userId={row.id}
              displayName={row.name}
              className="truncate font-medium hover:underline"
            />
          ) : (
            <span className="truncate font-medium">{row.name}</span>
          )}
          {row.id === viewerId ? <YouTag /> : null}
        </span>
      ),
    },
    {
      key: "role",
      header: "Role",
      sortField: "role",
      className: "w-32",
      cell: (row) => (
        <span
          className={cn(
            "font-medium",
            USER_ROLE_STYLES[row.role].textClassName
          )}
        >
          {USER_ROLE_STYLES[row.role].label}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      dropBelow: 880,
      className: "w-48",
      cell: (row) => (
        <span className={USER_STATUS_STYLES[row.status].textClassName}>
          {statusText(row)}
        </span>
      ),
    },
    {
      key: "machines",
      header: "Machines",
      sortField: "machines",
      className: "w-28 text-right",
      cell: (row) => <MachineCount row={row} />,
    },
    {
      key: "email",
      header: "Email",
      dropBelow: 960,
      className: "w-64 max-w-64",
      cell: (row) => <EmailCell row={row} />,
    },
    {
      key: "lastSeen",
      header: "Last seen",
      sortField: "lastSeen",
      dropBelow: 1040,
      className: "w-32",
      cell: (row) =>
        row.lastSignInAt ? (
          <span className="text-muted-foreground tabular-nums">
            {formatCompactAgeAgo(row.lastSignInAt)}
          </span>
        ) : (
          <Dash label="Never" />
        ),
    },
    {
      key: "joined",
      header: "Joined",
      dropBelow: 1120,
      className: "w-28",
      cell: (row) =>
        row.joinedAt ? (
          <span className="text-muted-foreground">
            {formatMonthYear(row.joinedAt)}
          </span>
        ) : (
          <Dash label="Not joined" />
        ),
    },
  ];
}

/**
 * A person as a phone row (users-list §3.11): avatar, name, and machine
 * count; then role and, for an Invited person, the invite; then Show email
 * and ⋯. A revealed email is a third line with Copy and Hide.
 */
function UserPhoneRow({
  row,
  isViewer,
}: {
  row: UserViewRow;
  isViewer: boolean;
}): React.JSX.Element {
  const [shown, setShown] = React.useState(false);
  const role = USER_ROLE_STYLES[row.role];
  return (
    <li
      data-user-id={row.id}
      className="border-b border-border py-2 pr-1 pl-4 sm:pl-8"
    >
      <div className="flex items-center gap-2.5">
        <UserAvatar row={row} className="size-8" />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2 text-[15px] leading-[22px]">
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              {row.status === "active" ? (
                <Link
                  href={`/u/${row.id}`}
                  className="truncate font-semibold hover:underline"
                >
                  {row.name}
                </Link>
              ) : (
                <span className="truncate font-semibold">{row.name}</span>
              )}
              {isViewer ? <YouTag /> : null}
            </span>
            <span className="shrink-0 text-[13px]">
              <MachineCount row={row} long />
            </span>
          </div>
          <div className="flex min-w-0 items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground">
            <span className={cn("font-medium", role.textClassName)}>
              {role.label}
            </span>
            {row.status === "invited" ? (
              <>
                <span aria-hidden="true">·</span>
                <span
                  className={cn(
                    "truncate",
                    USER_STATUS_STYLES.invited.textClassName
                  )}
                >
                  {statusText(row)}
                </span>
              </>
            ) : null}
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          className="size-11 shrink-0 text-muted-foreground"
          aria-label={`${shown ? "Hide" : "Show"} ${row.name}'s email`}
          aria-expanded={shown}
          onClick={() => setShown((value) => !value)}
        >
          {shown ? (
            <EyeOff aria-hidden="true" className="size-[18px]" />
          ) : (
            <Eye aria-hidden="true" className="size-[18px]" />
          )}
        </Button>
        <UserRowActions row={row} isViewer={isViewer} />
      </div>
      {shown ? (
        <div className="mt-1 flex min-w-0 items-center gap-1 pl-[42px] text-sm">
          <span className="truncate">{row.email}</span>
          <CopyButton
            value={row.email}
            aria-label={`Copy ${row.name}'s email`}
            className="z-auto size-11"
          />
        </div>
      ) : null}
    </li>
  );
}

/**
 * User View's rows as a Table (users-list §2.4, §3), with each person's
 * ⋯ menu (§4), and as phone rows below md (§3.11).
 */
export function UserViewTable({
  rows,
  viewerId,
  sort,
}: {
  rows: readonly UserViewRow[];
  viewerId: string;
  sort: ListSortModel;
}): React.JSX.Element {
  const columns = React.useMemo(() => userColumns(viewerId), [viewerId]);
  return (
    <ListTable
      label="Users"
      columns={columns}
      rows={rows}
      rowKey={(row) => row.id}
      rowData={(row) => ({ "data-user-id": row.id })}
      sort={sort}
      actions={(row) => (
        <UserRowActions row={row} isViewer={row.id === viewerId} />
      )}
      phoneRow={(row) => (
        <UserPhoneRow key={row.id} row={row} isViewer={row.id === viewerId} />
      )}
    />
  );
}
