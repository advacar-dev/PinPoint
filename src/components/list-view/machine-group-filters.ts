import {
  describeSelection,
  type ListOption,
  type ListOptionsFilterModel,
} from "~/components/list-view/types";
import { arraysEqual } from "~/lib/list-view/url-state";
import {
  canonicalCollectionFilterValues,
  canonicalTagFilterValues,
  type CollectionFilterOption,
  type TagFilterOption,
} from "~/lib/machine-groups/filter-values";

interface MachineGroupFilterInput<Option> {
  /** The control's name: "Tag" on Machines, "Machine tag" on Issues. */
  label: string;
  options: readonly Option[];
  selected: readonly string[];
  preset: readonly string[];
  onChange: (values: string[]) => void;
}

/**
 * The Tag filter (collections-and-tags 12.2–12.3): every tag, under its tag
 * type's heading in the tag browse's order, with a search box. A heading
 * opens or closes its group and never selects it; a person selects tags. Any List Host whose rows are
 * machines, or belong to one, uses this same control.
 */
export function buildTagFilter({
  label,
  options,
  selected,
  preset,
  onChange,
}: MachineGroupFilterInput<TagFilterOption>): ListOptionsFilterModel {
  const listOptions: ListOption[] = options.map((option) => ({
    value: option.value,
    label: option.label,
    group: option.groupKey,
    groupLabel: option.groupLabel,
  }));
  return {
    id: "tag",
    label,
    options: listOptions,
    groupHeadings: "collapse",
    searchPlaceholder: "Search tags",
    selected,
    valueLabel: describeSelection(selected, listOptions),
    atPreset: arraysEqual(selected, preset),
    onChange: (values) => onChange(canonicalTagFilterValues(values)),
    onReset: () => onChange([...preset]),
  };
}

/**
 * The Collection filter (collections-and-tags 12.4): the viewer's My
 * Collections by name, with a search box. The host offers it only to
 * signed-in people; the server accepts only these Collections whatever the
 * URL says.
 */
export function buildCollectionFilter({
  label,
  options,
  selected,
  preset,
  onChange,
}: MachineGroupFilterInput<CollectionFilterOption>): ListOptionsFilterModel {
  const listOptions: ListOption[] = options.map((option) => ({
    value: option.id,
    label: option.name,
  }));
  return {
    id: "collection",
    label,
    options: listOptions,
    searchPlaceholder: "Search collections",
    selected,
    valueLabel: describeSelection(selected, listOptions),
    atPreset: arraysEqual(selected, preset),
    onChange: (values) => onChange(canonicalCollectionFilterValues(values)),
    onReset: () => onChange([...preset]),
  };
}
