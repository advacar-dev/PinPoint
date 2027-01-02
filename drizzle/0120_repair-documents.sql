CREATE TABLE "repair_documents" (
	"opdb_id" text NOT NULL,
	"file_id" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"format" text NOT NULL,
	"size_bytes" bigint,
	"refreshed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repair_documents_opdb_id_file_id_pk" PRIMARY KEY("opdb_id","file_id"),
	CONSTRAINT "repair_documents_kind_check" CHECK (kind IN ('manual', 'schematic', 'parts_list', 'instruction_card')),
	CONSTRAINT "repair_documents_size_check" CHECK (size_bytes >= 0)
);
--> statement-breakpoint
ALTER TABLE "repair_documents" ENABLE ROW LEVEL SECURITY;