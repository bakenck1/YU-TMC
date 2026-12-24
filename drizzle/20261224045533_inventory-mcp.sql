CREATE TABLE "yu_inventory"."mcp_credentials" (
	"digest" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"binding" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "mcp_credentials_kind" CHECK ("yu_inventory"."mcp_credentials"."kind" in ('consent', 'code', 'access', 'refresh'))
);
--> statement-breakpoint
CREATE INDEX "mcp_credentials_expiry_idx" ON "yu_inventory"."mcp_credentials" USING btree ("expires_at");