-- Раздел «Документы» (Knowledge & Files Hub, задача 1475): папки, документы, чанки с FTS и real[] эмбеддингами, RLS по области видимости.
CREATE TABLE "kb_folders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "public"."workspaces"("id") ON DELETE cascade,
	"parent_id" uuid,
	"name" text NOT NULL,
	"visibility" text DEFAULT 'workspace' NOT NULL,
	"department_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"owner_id" uuid,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "kb_folders_ws_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "kb_folders_visibility_chk" CHECK ("visibility" in ('workspace','departments','private'))
);--> statement-breakpoint
ALTER TABLE "kb_folders" ADD CONSTRAINT "kb_folders_parent_fk" FOREIGN KEY ("workspace_id","parent_id") REFERENCES "public"."kb_folders"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_folders" ADD CONSTRAINT "kb_folders_owner_fk" FOREIGN KEY ("workspace_id","owner_id") REFERENCES "public"."members"("workspace_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kb_folders_ws_parent_idx" ON "kb_folders" USING btree ("workspace_id","parent_id");--> statement-breakpoint

CREATE TABLE "kb_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "public"."workspaces"("id") ON DELETE cascade,
	"folder_id" uuid,
	"title" text NOT NULL,
	"kind" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"mime_type" text DEFAULT '' NOT NULL,
	"size_bytes" bigint DEFAULT 0 NOT NULL,
	"s3_key" text,
	"version" integer DEFAULT 1 NOT NULL,
	"visibility" text DEFAULT 'workspace' NOT NULL,
	"department_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"index_status" text DEFAULT 'pending' NOT NULL,
	"index_error" text,
	"indexed_at" timestamp with time zone,
	"plain_text" text DEFAULT '' NOT NULL,
	"search_tsv" tsvector GENERATED ALWAYS AS (
		setweight(to_tsvector('russian', coalesce("title", '')), 'A') ||
		setweight(to_tsvector('english', coalesce("title", '')), 'A') ||
		setweight(to_tsvector('russian', coalesce("description", '') || ' ' || coalesce("plain_text", '')), 'B') ||
		setweight(to_tsvector('english', coalesce("description", '') || ' ' || coalesce("plain_text", '')), 'B')
	) STORED,
	"owner_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "kb_items_ws_id_uq" UNIQUE("workspace_id","id"),
	CONSTRAINT "kb_items_kind_chk" CHECK ("kind" in ('note','pdf','docx','video','file')),
	CONSTRAINT "kb_items_visibility_chk" CHECK ("visibility" in ('workspace','departments','private')),
	CONSTRAINT "kb_items_index_status_chk" CHECK ("index_status" in ('pending','ready','failed'))
);--> statement-breakpoint
ALTER TABLE "kb_items" ADD CONSTRAINT "kb_items_folder_fk" FOREIGN KEY ("workspace_id","folder_id") REFERENCES "public"."kb_folders"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_items" ADD CONSTRAINT "kb_items_owner_fk" FOREIGN KEY ("workspace_id","owner_id") REFERENCES "public"."members"("workspace_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kb_items_search_tsv_idx" ON "kb_items" USING gin ("search_tsv");--> statement-breakpoint
CREATE INDEX "kb_items_ws_folder_idx" ON "kb_items" USING btree ("workspace_id","folder_id");--> statement-breakpoint
CREATE INDEX "kb_items_ws_kind_idx" ON "kb_items" USING btree ("workspace_id","kind");--> statement-breakpoint

CREATE TABLE "kb_chunks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "public"."workspaces"("id") ON DELETE cascade,
	"item_id" uuid NOT NULL,
	"chunk_index" integer NOT NULL,
	"content" text NOT NULL,
	"search_tsv" tsvector GENERATED ALWAYS AS (
		to_tsvector('russian', "content") || to_tsvector('english', "content")
	) STORED,
	"embedding" real[],
	"embedding_model" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "kb_chunks" ADD CONSTRAINT "kb_chunks_item_fk" FOREIGN KEY ("workspace_id","item_id") REFERENCES "public"."kb_items"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kb_chunks_search_tsv_idx" ON "kb_chunks" USING gin ("search_tsv");--> statement-breakpoint
CREATE INDEX "kb_chunks_ws_item_idx" ON "kb_chunks" USING btree ("workspace_id","item_id","chunk_index");--> statement-breakpoint

-- Текущий участник воркспейса по app_user_id() и app_workspace_id()
CREATE OR REPLACE FUNCTION app_member_id() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT m.id
  FROM members m
  WHERE m.user_id = app_user_id()
    AND m.workspace_id = app_workspace_id()
    AND m.status <> 'deactivated'
  LIMIT 1
$$;--> statement-breakpoint
ALTER FUNCTION app_member_id() OWNER TO app_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_member_id() TO app_user, app_worker;--> statement-breakpoint

-- Проверка видимости области «Документов»: админы/владельцы и системный контекст видят всё,
-- workspace — все участники, private — только владелец, departments — владелец и сотрудники указанных/дочерних отделов.
CREATE OR REPLACE FUNCTION app_can_read_kb_scope(ws_id uuid, vis text, dept_ids uuid[], owner uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_user_id uuid;
  v_role text;
  v_member_id uuid;
  v_allowed boolean;
BEGIN
  IF current_setting('app.system', true) IN ('on', 'true') THEN
    RETURN true;
  END IF;

  v_user_id := app_user_id();
  IF v_user_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT ms.role INTO v_role
  FROM memberships ms
  WHERE ms.user_id = v_user_id AND ms.workspace_id = ws_id
  LIMIT 1;

  IF v_role IN ('owner', 'admin') THEN
    RETURN true;
  END IF;

  IF vis = 'workspace' THEN
    RETURN true;
  END IF;

  v_member_id := app_member_id();
  IF v_member_id IS NULL THEN
    RETURN false;
  END IF;

  IF vis = 'private' THEN
    RETURN owner = v_member_id;
  END IF;

  IF vis = 'departments' THEN
    IF owner = v_member_id THEN
      RETURN true;
    END IF;
    IF dept_ids IS NULL OR cardinality(dept_ids) = 0 THEN
      RETURN false;
    END IF;
    WITH RECURSIVE dept_tree AS (
      SELECT d.id
      FROM departments d
      WHERE d.workspace_id = ws_id AND d.archived_at IS NULL AND d.id = ANY(dept_ids)
      UNION
      SELECT d.id
      FROM departments d
      JOIN dept_tree dt ON d.parent_id = dt.id
      WHERE d.workspace_id = ws_id AND d.archived_at IS NULL
    )
    SELECT EXISTS (
      SELECT 1
      FROM dept_tree dt
      LEFT JOIN department_members dm
        ON dm.workspace_id = ws_id AND dm.department_id = dt.id AND dm.member_id = v_member_id
      LEFT JOIN departments d
        ON d.workspace_id = ws_id AND d.id = dt.id AND d.head_member_id = v_member_id
      WHERE dm.member_id IS NOT NULL OR d.id IS NOT NULL
    ) INTO v_allowed;
    RETURN coalesce(v_allowed, false);
  END IF;

  RETURN false;
END;
$$;--> statement-breakpoint
ALTER FUNCTION app_can_read_kb_scope(uuid, text, uuid[], uuid) OWNER TO app_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_can_read_kb_scope(uuid, text, uuid[], uuid) TO app_user, app_worker;--> statement-breakpoint

-- Изоляция арендаторов, RLS и права ролям (app_user / app_worker)
SELECT app_secure_tenant_table('public.kb_folders'::regclass);--> statement-breakpoint
SELECT app_secure_tenant_table('public.kb_items'::regclass);--> statement-breakpoint
SELECT app_secure_tenant_table('public.kb_chunks'::regclass);--> statement-breakpoint

CREATE POLICY kb_scope_access ON "kb_folders" AS RESTRICTIVE FOR ALL TO app_user
  USING (app_can_read_kb_scope("workspace_id", "visibility", "department_ids", "owner_id"));--> statement-breakpoint

CREATE POLICY kb_scope_access ON "kb_items" AS RESTRICTIVE FOR ALL TO app_user
  USING (
    CASE WHEN "folder_id" IS NOT NULL THEN
      EXISTS (
        SELECT 1 FROM "kb_folders" f
        WHERE f."workspace_id" = "kb_items"."workspace_id"
          AND f."id" = "kb_items"."folder_id"
          AND app_can_read_kb_scope(f."workspace_id", f."visibility", f."department_ids", f."owner_id")
      )
    ELSE
      app_can_read_kb_scope("workspace_id", "visibility", "department_ids", "owner_id")
    END
  );--> statement-breakpoint

CREATE POLICY kb_scope_access ON "kb_chunks" AS RESTRICTIVE FOR ALL TO app_user
  USING (
    EXISTS (
      SELECT 1 FROM "kb_items" i
      WHERE i."workspace_id" = "kb_chunks"."workspace_id"
        AND i."id" = "kb_chunks"."item_id"
    )
  );
