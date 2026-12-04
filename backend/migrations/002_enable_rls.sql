-- Turn on Row Level Security for every table, with no policies.
--
-- Why: on Supabase, tables in the `public` schema can be reachable through Supabase's own Data API (REST/GraphQL)
-- using the project's public key. With RLS on and no policies, that API sees nothing.
--
-- The app is not affected: it connects as the table owner, and owners bypass RLS. On plain PostgreSQL this is harmless.

ALTER TABLE agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE followups ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge ENABLE ROW LEVEL SECURITY;
ALTER TABLE settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE schema_migrations ENABLE ROW LEVEL SECURITY;
