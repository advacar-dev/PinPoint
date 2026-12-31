"use client";

import type React from "react";
import { useCallback, useRef, useState } from "react";
import { MessageSquarePlus } from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "~/components/ui/sheet";
import { AddCommentForm } from "~/components/issues/AddCommentForm";
import {
  commentDraftKey,
  draftHasContent,
  useCommentDraft,
} from "~/components/issues/comment-draft";
import { useActiveIssueSection } from "~/components/issues/IssueSectionTabs";

interface FloatingCommentButtonProps {
  issueId: string;
  /** The signed-in viewer, whose comment draft the sheet restores. */
  userId: string;
}

/**
 * Mobile-only floating Comment button (spec issue-detail §8.3). Sits above the
 * bottom tab bar on the Issue tab only — the tab that shows Activity — and
 * opens the comment composer in a sheet, which closes once the comment posts.
 * Dismissing the sheet with a comment typed asks before discarding it
 * (design-bible §17); a reload or a lost connection still keeps the draft.
 *
 * - Renders inside `IssueSections`, which says which tab is showing
 * - Hidden from `md:` up, where the comment box sits inline in Activity
 * - z-30 stays under the tab bar's z-50; it sits `--floating-action-gap`
 *   above the 56px tab bar plus the safe area and is `--floating-action-height`
 *   tall (globals.css)
 * - `data-floating-action` makes the app's scroller reserve that clearance,
 *   so focused content never lands under the button (WCAG 2.4.11)
 * - The caller renders it only for signed-in viewers
 */
export function FloatingCommentButton({
  issueId,
  userId,
}: FloatingCommentButtonProps): React.JSX.Element | null {
  const [open, setOpen] = useState(false);
  const section = useActiveIssueSection();
  // The same draft the composer writes, read here so the sheet knows whether
  // dismissing it would lose a comment. Discard empties it.
  const draft = useCommentDraft(
    commentDraftKey(userId, issueId),
    "floating-comment-sheet"
  );
  const dirty = draftHasContent(draft.snapshot.draft);
  // The comment just posted, to bring into view once the sheet closes.
  const postedIdRef = useRef<string | null>(null);

  // Stable, so the composer's success effect never re-runs for one post.
  const handlePosted = useCallback((commentId: string) => {
    postedIdRef.current = commentId;
    setOpen(false);
  }, []);

  if (section !== "issue") return null;

  return (
    <div
      className="fixed right-4 bottom-[calc(56px+env(safe-area-inset-bottom)+var(--floating-action-gap))] z-30 md:hidden"
      data-floating-action
    >
      <Sheet
        open={open}
        onOpenChange={setOpen}
        dirty={dirty}
        onDiscard={draft.clear}
      >
        <SheetTrigger asChild>
          <button
            type="button"
            className="flex h-(--floating-action-height) items-center gap-2 rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground shadow-lg transition-colors duration-150 hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            data-testid="floating-comment-button"
          >
            <MessageSquarePlus className="size-4" aria-hidden="true" />
            Comment
          </button>
        </SheetTrigger>
        <SheetContent
          side="bottom"
          className="max-h-[80dvh] gap-0 overflow-y-auto"
          // A 44px close target (spec §13.2), centered on the title line.
          closeClassName="top-1.5 right-1.5 flex size-11 items-center justify-center rounded-md"
          // After a post, show the new comment and move focus to it, rather
          // than back to the Comment button.
          onCloseAutoFocus={(event) => {
            const postedId = postedIdRef.current;
            postedIdRef.current = null;
            const posted = postedId
              ? document.getElementById(`comment-${postedId}`)
              : null;
            if (!posted) return;
            event.preventDefault();
            posted.scrollIntoView({ block: "center" });
            if (!posted.hasAttribute("tabindex")) {
              posted.setAttribute("tabindex", "-1");
            }
            posted.focus({ preventScroll: true });
          }}
        >
          <SheetHeader className="pb-2">
            <SheetTitle>Add a comment</SheetTitle>
            <SheetDescription className="sr-only">
              Comment on this issue. Mentions and image attachments are
              supported.
            </SheetDescription>
          </SheetHeader>
          <div className="px-4">
            <AddCommentForm
              issueId={issueId}
              userId={userId}
              quick
              onSubmitSuccess={handlePosted}
            />
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
