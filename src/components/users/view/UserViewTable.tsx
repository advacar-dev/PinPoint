"use client";

import * as React from "react";
import Link from "next/link";
import { Eye, EyeOff } from "lucide-react";
import {
  ListTable,
  type ListSortModel,
  type ListTableColumn,
} from "~/components/list-view";
import {
  LIST_ROW_RAISED,
  ListRow,
  ListRowTitleLink,
} from "~/components/list-view/ListRow";
import { PersonHoverCard } from "~/components/people/PersonHoverCard";
import { Avatar, AvatarFallback, AvatarImage } from "~/components/ui/avatar";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { CopyButton } from "~/components/ui/copy-button";
import { formatCompactAgeAgo, formatDate, formatMonthYear } from "~/lib/dates";
import { ownerMachinesHref } from "~/lib/machines/links";
import { USER_ROLE_STYLES, USER_STATUS_STYLES } from "~/lib/users/view/config";
import { cn } from "~/lib/utils";
import type { UserViewRow } from "~/lib/types";
import { UserRowActions, UserRowActionsProvider } from "./UserRowActions";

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

/** Follows the Organization account's name (users-list §3.2). */
function OrganizationBadge(): React.JSX.Element {
  return (
    <Badge className="border-transparent bg-secondary-container text-on-secondary-container">
      Organization
    </Badge>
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
  className,
}: {
  row: UserViewRow;
  /** Spells out "machines", as phone rows do. */
  long?: boolean;
  className?: string;
}): React.JSX.Element {
  if (row.machineCount === 0) return <Dash label="No machines" />;
  const noun = row.machineCount === 1 ? "machine" : "machines";
  return (
    <Link
      href={ownerMachinesHref(row.id)}
      aria-label={`${row.machineCount} ${noun} owned by ${row.name}`}
      className={cn(
        "font-medium text-primary tabular-nums underline-offset-4 hover:underline focus-visible:underline",
        className
      )}
    >
      {row.machineCount}
      {/* Phone rows spell out the noun where there is room for it. */}
      {long ? <span className="max-[379px]:hidden"> {noun}</span> : null}
    </Link>
  );
}

/**
 * The Email header's Show emails toggle (users-list §3.7). It starts off on
 * every page load and is not remembered.
 */
function ShowEmailsToggle({
  shown,
  onToggle,
}: {
  shown: boolean;
  onToggle: () => void;
}): React.JSX.Element {
  const Icon = shown ? EyeOff : Eye;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="h-7 gap-1 px-2 text-xs font-medium text-muted-foreground"
      aria-pressed={shown}
      onClick={onToggle}
    >
      <Icon aria-hidden="true" className="size-3.5" />
      {shown ? "Hide emails" : "Show emails"}
    </Button>
  );
}

/** A line's email: masked until Show emails is on, then with Copy (§3.7). */
function EmailCell({
  row,
  shown,
}: {
  row: UserViewRow;
  shown: boolean;
}): React.JSX.Element {
  if (!shown) {
    return (
      <span className="text-muted-foreground">
        <span aria-hidden="true">••••••••</span>
        <span className="sr-only">Hidden</span>
      </span>
    );
  }
  return (
    <span className="inline-flex max-w-full items-center gap-0.5">
      <span className="truncate" title={row.email}>
        {row.email}
      </span>
      <CopyButton
        value={row.email}
        aria-label={`Copy ${row.name}'s email`}
        className="z-auto"
      />
    </span>
  );
}

function userColumns({
  viewerId,
  emailsShown,
  toggleEmails,
}: {
  viewerId: string;
  emailsShown: boolean;
  toggleEmails: () => void;
}): ListTableColumn<UserViewRow>[] {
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
          {row.isOrganizationAccount ? <OrganizationBadge /> : null}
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
      headerEnd: (
        <ShowEmailsToggle shown={emailsShown} onToggle={toggleEmails} />
      ),
      dropBelow: 960,
      className: "w-80 max-w-80",
      cell: (row) => <EmailCell row={row} shown={emailsShown} />,
    },
    {
      key: "lastSignIn",
      header: "Last sign-in",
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
 * A person as a phone row (users-list §3.11), on the shared List Row: avatar,
 * name, and machine count; then role and, for an Invited person, the
 * invite; then ⋯, which shows their email (§4.5).
 */
function UserPhoneRow({
  row,
  isViewer,
}: {
  row: UserViewRow;
  isViewer: boolean;
}): React.JSX.Element {
  const role = USER_ROLE_STYLES[row.role];
  return (
    <ListRow
      data={{ "data-user-id": row.id }}
      leading={<UserAvatar row={row} className="size-8" />}
      title={
        <span className="flex min-w-0 items-center gap-1.5">
          {row.status === "active" ? (
            <ListRowTitleLink href={`/u/${row.id}`} truncate>
              {row.name}
            </ListRowTitleLink>
          ) : (
            <span className="truncate font-semibold">{row.name}</span>
          )}
          {row.isOrganizationAccount ? <OrganizationBadge /> : null}
          {isViewer ? <YouTag /> : null}
        </span>
      }
      titleEnd={
        <span className="text-[13px]">
          <MachineCount row={row} long className={LIST_ROW_RAISED} />
        </span>
      }
      details={
        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[13px] leading-5 whitespace-nowrap text-muted-foreground">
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
      }
      action={<UserRowActions row={row} isViewer={isViewer} />}
    />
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
  const [emailsShown, setEmailsShown] = React.useState(false);
  const columns = React.useMemo(
    () =>
      userColumns({
        viewerId,
        emailsShown,
        toggleEmails: () => setEmailsShown((shown) => !shown),
      }),
    [viewerId, emailsShown]
  );
  return (
    <UserRowActionsProvider>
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
    </UserRowActionsProvider>
  );
}
