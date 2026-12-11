import { log } from "~/lib/logger";

export interface EventPersonRow {
  role: string;
  userId: string | null;
  invitedId: string | null;
  userName: string | null;
  invitedName: string | null;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

/** Narrow the JSON the people subquery returns; a malformed entry is dropped. */
export function parseEventPeople(raw: unknown): EventPersonRow[] {
  // A driver configured to pass json through unparsed hands the aggregate back
  // as text, so accept both shapes.
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      log.warn(
        { action: "parseEventPeople", length: raw.length },
        "Timeline people came back as text that is not valid JSON; dropping them"
      );
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  const people: EventPersonRow[] = [];
  for (const entry of value) {
    const item: unknown = entry;
    if (
      typeof item === "object" &&
      item !== null &&
      "role" in item &&
      typeof item.role === "string" &&
      "userId" in item &&
      isNullableString(item.userId) &&
      "invitedId" in item &&
      isNullableString(item.invitedId) &&
      "userName" in item &&
      isNullableString(item.userName) &&
      "invitedName" in item &&
      isNullableString(item.invitedName)
    ) {
      people.push({
        role: item.role,
        userId: item.userId,
        invitedId: item.invitedId,
        userName: item.userName,
        invitedName: item.invitedName,
      });
    }
  }
  return people;
}
