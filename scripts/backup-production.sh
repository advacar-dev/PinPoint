#!/bin/bash
set -e

# Configuration
BACKUP_DIR="$HOME/.pinpoint/db-backups"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
BACKUP_FILE="$BACKUP_DIR/pinpoint_prod_$TIMESTAMP.sql"
PROD_REF="udhesuizjsgxfeotqybn"

# Colors for output
GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m' # No Color

echo -e "${BLUE}🚀 Starting manual backup of PinPoint production database...${NC}"

# Verify we're linked to the correct production project
echo -e "${BLUE}ℹ️  Checking current Supabase project link...${NC}"
CURRENT_REF=$(cat supabase/.temp/project-ref 2>/dev/null || echo "")

if [ -z "$CURRENT_REF" ]; then
    echo -e "${RED}❌ No Supabase project linked. Run 'supabase link' first.${NC}"
    exit 1
fi

if [ "$CURRENT_REF" != "$PROD_REF" ]; then
    echo -e "${RED}❌ Currently linked to project: $CURRENT_REF${NC}"
    echo -e "${RED}   Expected production project: $PROD_REF${NC}"
    echo -e "${YELLOW}⚠️  Refusing to backup wrong environment.${NC}"
    exit 1
fi

echo -e "${GREEN}✓ Confirmed linked to production project: $PROD_REF${NC}"

# Ensure backup directory exists
mkdir -p "$BACKUP_DIR"

# Run supabase db dump
# We use --data-only because we want to seed a local DB that already has the schema applied via Drizzle
# We restrict to --schema public to avoid conflicts with local auth/internal tables
# --remote is required: since Supabase CLI v3 a bare `db dump` dumps the LOCAL
# stack, which would silently write local data into a pinpoint_prod_* file.
# Bare --remote means the linked project, verified to be PROD_REF above.
echo -e "${BLUE}📥 Dumping production data (public schema, data-only)...${NC}"

if supabase db dump --remote --data-only --schema public > "$BACKUP_FILE"; then
    echo -e "${GREEN}✅ Backup successful!${NC}"
    echo -e "${GREEN}📄 Location: $BACKUP_FILE${NC}"

    # Show file size
    DU_OUT=$(du -h "$BACKUP_FILE" | cut -f1)
    echo -e "${BLUE}📊 Size: $DU_OUT${NC}"

    # Residual-risk notice. This script REQUIRES the ambient `supabase link`
    # state (it reads supabase/.temp/project-ref above and `supabase db dump`
    # resolves the linked project + its stored DB password), so it deliberately
    # does NOT unlink afterwards — that would turn one-time setup into a
    # per-backup step and break the next `pnpm run db:backup`.
    #
    # Scope of the risk, stated precisely so nobody over- or under-reacts:
    # since CLI v3, commands that can run locally (db dump/push/pull/reset,
    # migration *) target the local stack unless given `--remote`, and every
    # hosted change asks for confirmation. What targets prod from this
    # directory is a bare `--remote` (or the deprecated `--linked`), plus the
    # hosted-only commands (`secrets`, `backups`, `functions deploy`).
    echo ""
    echo -e "${YELLOW}⚠️  This directory is still linked to PRODUCTION ($PROD_REF).${NC}"
    echo -e "${YELLOW}   Supabase CLI commands run with a bare --remote (or --linked),${NC}"
    echo -e "${YELLOW}   and hosted-only commands such as secrets, will target prod from here.${NC}"
    echo -e "${YELLOW}   (Commands without --remote target the local stack and are NOT affected.)${NC}"
    echo -e "${BLUE}   Drop the link when you're done: supabase unlink${NC}"
else
    echo -e "\033[0;31m❌ Backup failed!${NC}"
    # Remove empty or partial file
    [ -f "$BACKUP_FILE" ] && rm "$BACKUP_FILE"
    exit 1
fi
