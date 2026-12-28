CREATE TABLE "place_notes" (
	"user_id" uuid NOT NULL,
	"place_id" text NOT NULL,
	"place_name" text NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "place_notes_pk" PRIMARY KEY("user_id","place_id"),
	CONSTRAINT "place_notes_text_len_ck" CHECK (length("place_notes"."text") BETWEEN 1 AND 300)
);
--> statement-breakpoint
ALTER TABLE "place_notes" ADD CONSTRAINT "place_notes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;