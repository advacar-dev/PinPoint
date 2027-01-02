-- Deliberate drops: no code names these columns since #2919 and #2928, and every
-- production row holds null in them. The notifications table is a few thousand
-- rows, so the index swap holds its lock for milliseconds under the runner's
-- 5s lock_timeout.
-- squawk-ignore require-concurrent-index-deletion
DROP INDEX "idx_notifications_user_unread";--> statement-breakpoint
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX "idx_notifications_user_created" ON "notifications" USING btree ("user_id","created_at");--> statement-breakpoint
-- squawk-ignore ban-drop-column
ALTER TABLE "issue_images" DROP COLUMN "cropped_image_url";--> statement-breakpoint
-- squawk-ignore ban-drop-column
ALTER TABLE "issue_images" DROP COLUMN "cropped_blob_pathname";--> statement-breakpoint
-- squawk-ignore ban-drop-column
ALTER TABLE "notification_preferences" DROP COLUMN "discord_notice_lease_id";--> statement-breakpoint
-- squawk-ignore ban-drop-column
ALTER TABLE "notification_preferences" DROP COLUMN "discord_notice_lease_expires_at";--> statement-breakpoint
-- squawk-ignore ban-drop-column
ALTER TABLE "notification_preferences" DROP COLUMN "discord_dm_blocked_at";--> statement-breakpoint
-- squawk-ignore ban-drop-column
ALTER TABLE "notifications" DROP COLUMN "read_at";