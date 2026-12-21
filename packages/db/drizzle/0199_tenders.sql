-- Тендеры (коммерческие, 44-ФЗ, 223-ФЗ): таблицы tenders и tender_rounds + признак is_tender_draft у objects.
ALTER TABLE "objects" ADD COLUMN IF NOT EXISTS "is_tender_draft" boolean DEFAULT false NOT NULL;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "tenders" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL,
  "number" text NOT NULL,
  "title" text NOT NULL,
  "tender_type" text DEFAULT 'commercial' NOT NULL,
  "stage" text DEFAULT 'new' NOT NULL,
  "customer_id" uuid,
  "manager_id" uuid,
  "platform" text DEFAULT '' NOT NULL,
  "external_number" text DEFAULT '' NOT NULL,
  "external_url" text DEFAULT '' NOT NULL,
  "address" text DEFAULT '' NOT NULL,
  "nmck" numeric(18, 2),
  "submitted_price" numeric(18, 2),
  "submission_deadline" date,
  "bidding_date" date,
  "has_security" boolean DEFAULT false NOT NULL,
  "bid_security_kind" text DEFAULT 'none' NOT NULL,
  "bid_security_amount" numeric(18, 2),
  "bid_security_return_date" date,
  "contract_security_kind" text DEFAULT 'none' NOT NULL,
  "contract_security_amount" numeric(18, 2),
  "contract_security_return_date" date,
  "allow_rebidding" boolean DEFAULT false NOT NULL,
  "object_id" uuid,
  "converted_at" timestamp with time zone,
  "lost_reason" text DEFAULT '' NOT NULL,
  "note" text DEFAULT '' NOT NULL,
  "archived_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "tenders_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "tenders_customer_fk" FOREIGN KEY ("workspace_id", "customer_id") REFERENCES "public"."companies"("workspace_id", "id") ON DELETE set null,
  CONSTRAINT "tenders_manager_fk" FOREIGN KEY ("workspace_id", "manager_id") REFERENCES "public"."members"("workspace_id", "id") ON DELETE set null,
  CONSTRAINT "tenders_object_fk" FOREIGN KEY ("workspace_id", "object_id") REFERENCES "public"."objects"("workspace_id", "id") ON DELETE set null,
  CONSTRAINT "tenders_type_chk" CHECK ("tender_type" in ('commercial','fz44','fz223')),
  CONSTRAINT "tenders_stage_chk" CHECK ("stage" in ('new','prep','calculating','approval','submitted','rebidding','won','lost','cancelled')),
  CONSTRAINT "tenders_bid_sec_kind_chk" CHECK ("bid_security_kind" in ('none','cash','bank_guarantee')),
  CONSTRAINT "tenders_contract_sec_kind_chk" CHECK ("contract_security_kind" in ('none','cash','bank_guarantee'))
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "tenders_ws_number_uq" ON "tenders" ("workspace_id", lower("number")) WHERE "archived_at" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tenders_ws_stage_idx" ON "tenders" ("workspace_id", "stage");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tenders_ws_deadline_idx" ON "tenders" ("workspace_id", "submission_deadline");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "tender_rounds" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL,
  "tender_id" uuid NOT NULL,
  "round_number" integer NOT NULL,
  "kind" text DEFAULT 'rebid' NOT NULL,
  "round_date" date NOT NULL,
  "proposed_price" numeric(18, 2) NOT NULL,
  "cost_estimate" numeric(18, 2),
  "status" text DEFAULT 'draft' NOT NULL,
  "note" text DEFAULT '' NOT NULL,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "tender_rounds_ws_id_uq" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "tender_rounds_tender_fk" FOREIGN KEY ("workspace_id", "tender_id") REFERENCES "public"."tenders"("workspace_id", "id") ON DELETE cascade,
  CONSTRAINT "tender_rounds_created_by_fk" FOREIGN KEY ("workspace_id", "created_by") REFERENCES "public"."members"("workspace_id", "id") ON DELETE set null,
  CONSTRAINT "tender_rounds_kind_chk" CHECK ("kind" in ('initial','rebid','final')),
  CONSTRAINT "tender_rounds_status_chk" CHECK ("status" in ('draft','submitted','accepted','rejected')),
  CONSTRAINT "tender_rounds_num_chk" CHECK ("round_number" >= 1)
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "tender_rounds_tender_idx" ON "tender_rounds" ("workspace_id", "tender_id", "round_number");--> statement-breakpoint

SELECT app_secure_tenant_table('public.tenders'::regclass);--> statement-breakpoint
SELECT app_secure_tenant_table('public.tender_rounds'::regclass);
