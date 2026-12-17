ALTER TABLE channel_aliases ADD COLUMN kind TEXT NOT NULL DEFAULT 'auto';
--> statement-breakpoint
ALTER TABLE channel_bindings ADD COLUMN chat_kind TEXT NOT NULL DEFAULT 'auto';
