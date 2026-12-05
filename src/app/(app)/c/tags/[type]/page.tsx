import type React from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Breadcrumb } from "~/components/layout/Breadcrumb";
import { PageContainer } from "~/components/layout/PageContainer";
import { PageHeader } from "~/components/layout/PageHeader";
import { TagList } from "~/components/tags/TagList";
import { TagTypePageActions } from "~/components/tags/TagTypePageActions";
import { getViewer } from "~/lib/auth/viewer";
import { checkPermission, getAccessLevel } from "~/lib/permissions/helpers";
import { tagCountPhrase, tagTypeChoiceLabel } from "~/lib/tags/choice";
import { listTags } from "~/lib/tags/tags";
import type { TagGroup } from "~/lib/tags/types";
import { getExclusiveConflicts } from "./_data";

interface PageProps {
  params: Promise<{ type: string }>;
}

type TypeGroup = Extract<TagGroup, { kind: "automatic" | "hand" }>;

/**
 * The tag type at `/c/tags/<segment>`: an automatic type by its id, else a
 * hand-applied type by its slug (spec 7.7). Tags with no tag type have no page.
 */
async function findTypeGroup(segment: string): Promise<TypeGroup | null> {
  const groups = await listTags();
  for (const group of groups) {
    if (group.kind === "automatic" && group.type.id === segment) return group;
  }
  for (const group of groups) {
    if (group.kind === "hand" && group.type.slug === segment) return group;
  }
  return null;
}

function typeLabel(group: TypeGroup): string {
  return group.kind === "automatic" ? group.type.label : group.type.name;
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { type } = await params;
  const group = await findTypeGroup(type);
  return {
    title: group ? `${typeLabel(group)} Tags | PinPoint` : "Tags | PinPoint",
  };
}

/** A tag type's page (spec collections-and-tags 7.7–7.8, 11.12). */
export default async function TagTypePage({
  params,
}: PageProps): Promise<React.JSX.Element> {
  const { type } = await params;
  const group = await findTypeGroup(type);
  if (!group) notFound();

  const viewer = await getViewer();
  // Only hand-applied types are managed; automatic ones follow machine data.
  const managed =
    group.kind === "hand" &&
    checkPermission("tags.manage", getAccessLevel(viewer.role))
      ? group
      : null;
  // Opens the one-per-machine dialog already knowing what blocks it (11.7).
  const conflicts =
    managed && !managed.type.exclusive
      ? await getExclusiveConflicts(managed.type.id)
      : [];

  return (
    <PageContainer size="standard">
      <div className="space-y-6">
        <div className="space-y-1">
          <Breadcrumb section="tags" />
          {/* One header for tag type and settings tag pages: the title,
              the page actions level with it, and one line under it saying
              what kind of tag type this is (spec 7.8, 7.10). */}
          <PageHeader
            title={typeLabel(group)}
            subtitle={
              group.kind === "automatic"
                ? `Automatic · ${group.type.source}`
                : `${tagCountPhrase(group.tags.length)} · ${tagTypeChoiceLabel(group.type.exclusive)}`
            }
            pageActions={
              managed ? (
                <TagTypePageActions
                  tagTypeId={managed.type.id}
                  name={managed.type.name}
                  tagCount={managed.tags.length}
                  exclusive={managed.type.exclusive}
                  exclusiveConflicts={conflicts}
                />
              ) : null
            }
          />
        </div>
        {group.tags.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            No tags yet
          </p>
        ) : (
          <TagList
            tags={group.tags.map((tag) => ({
              href: tag.href,
              name: tag.name,
              machineCount: tag.machineCount,
            }))}
          />
        )}
      </div>
    </PageContainer>
  );
}
