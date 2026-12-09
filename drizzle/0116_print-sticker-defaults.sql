-- PP-e0ra: a person's saved print defaults for coin door stickers
-- (coin-door-stickers 4.15). Nullable, no default: null means the person has
-- not saved defaults, and the app falls back to the spec defaults (4.11). No
-- RLS change: the app writes user_profiles through Drizzle, and REST roles
-- stay denied (0113).
--
-- Rollback: ALTER TABLE "user_profiles" DROP COLUMN "print_sticker_defaults";
ALTER TABLE "user_profiles" ADD COLUMN "print_sticker_defaults" jsonb;
