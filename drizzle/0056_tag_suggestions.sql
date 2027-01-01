CREATE TYPE "public"."tag_proposal_status" AS ENUM('pending', 'accepted', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."tag_suggestion_source" AS ENUM('exact_history', 'similar_history', 'model');--> statement-breakpoint
CREATE TYPE "public"."tag_suggestion_status" AS ENUM('pending', 'rejected');--> statement-breakpoint
CREATE TABLE "tag_model_attempts" (
	"transaction_id" uuid PRIMARY KEY NOT NULL,
	"asked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tag_proposal_items" (
	"proposal_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	"left_out" boolean DEFAULT false NOT NULL,
	CONSTRAINT "tag_proposal_items_proposal_id_transaction_id_pk" PRIMARY KEY("proposal_id","transaction_id")
);
--> statement-breakpoint
CREATE TABLE "tag_proposals" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" text NOT NULL,
	"status" "tag_proposal_status" DEFAULT 'pending' NOT NULL,
	"tag_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "tag_proposals_name_check" CHECK (char_length("tag_proposals"."name") BETWEEN 1 AND 60 AND btrim("tag_proposals"."name") <> ''),
	CONSTRAINT "tag_proposals_decided_at_check" CHECK (("tag_proposals"."decided_at" IS NULL) = ("tag_proposals"."status" = 'pending')),
	CONSTRAINT "tag_proposals_tag_id_check" CHECK ("tag_proposals"."tag_id" IS NULL OR "tag_proposals"."status" = 'accepted')
);
--> statement-breakpoint
CREATE TABLE "tag_suggestions" (
	"transaction_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	"source" "tag_suggestion_source",
	"status" "tag_suggestion_status" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "tag_suggestions_transaction_id_tag_id_pk" PRIMARY KEY("transaction_id","tag_id"),
	CONSTRAINT "tag_suggestions_decided_at_check" CHECK (("tag_suggestions"."decided_at" IS NULL) = ("tag_suggestions"."status" = 'pending')),
	CONSTRAINT "tag_suggestions_source_check" CHECK ("tag_suggestions"."status" <> 'pending' OR "tag_suggestions"."source" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "tag_model_attempts" ADD CONSTRAINT "tag_model_attempts_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_proposal_items" ADD CONSTRAINT "tag_proposal_items_proposal_id_tag_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."tag_proposals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_proposal_items" ADD CONSTRAINT "tag_proposal_items_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_proposals" ADD CONSTRAINT "tag_proposals_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_suggestions" ADD CONSTRAINT "tag_suggestions_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_suggestions" ADD CONSTRAINT "tag_suggestions_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tag_proposal_items_transaction_id_idx" ON "tag_proposal_items" USING btree ("transaction_id");--> statement-breakpoint
CREATE INDEX "tag_suggestions_tag_id_status_idx" ON "tag_suggestions" USING btree ("tag_id","status");