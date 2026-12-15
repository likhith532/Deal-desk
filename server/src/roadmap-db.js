export async function initRoadmapDb(query) {
  // Additive roadmap schema. Existing proposal and user records are never replaced.
  await query(`CREATE TABLE IF NOT EXISTS proposal_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    proposal_id UUID NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    version_number INTEGER NOT NULL,
    snapshot JSONB NOT NULL,
    actor TEXT NOT NULL DEFAULT 'system',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(proposal_id, version_number)
  )`);
  await query('CREATE INDEX IF NOT EXISTS proposal_versions_user_created_idx ON proposal_versions(user_id, proposal_id, created_at DESC)');

  await query(`CREATE TABLE IF NOT EXISTS clients (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    email TEXT,
    company TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    normalized_key TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(user_id, normalized_key)
  )`);
  await query('ALTER TABLE proposals ADD COLUMN IF NOT EXISTS client_id UUID REFERENCES clients(id) ON DELETE SET NULL');
  await query('CREATE INDEX IF NOT EXISTS proposals_client_id_idx ON proposals(client_id) WHERE client_id IS NOT NULL');
  await query(`INSERT INTO clients(user_id,name,email,normalized_key)
    SELECT DISTINCT ON (user_id, lower(btrim(COALESCE(NULLIF(client_email,''),client_name))))
      user_id, client_name, NULLIF(client_email,''), lower(btrim(COALESCE(NULLIF(client_email,''),client_name)))
    FROM proposals
    WHERE btrim(COALESCE(client_name,'')) <> ''
    ORDER BY user_id, lower(btrim(COALESCE(NULLIF(client_email,''),client_name))), updated_at DESC
    ON CONFLICT (user_id, normalized_key) DO NOTHING`);
  await query(`UPDATE proposals p SET client_id=c.id
    FROM clients c
    WHERE p.client_id IS NULL
      AND p.user_id=c.user_id
      AND lower(btrim(COALESCE(NULLIF(p.client_email,''),p.client_name)))=c.normalized_key`);
  await query(`CREATE OR REPLACE FUNCTION dealdesk_sync_proposal_client() RETURNS trigger AS $$
    DECLARE client_key TEXT; linked_client_id UUID;
    BEGIN
      client_key := lower(btrim(COALESCE(NULLIF(NEW.client_email,''), NEW.client_name)));
      IF client_key IS NULL OR client_key = '' THEN
        NEW.client_id := NULL;
        RETURN NEW;
      END IF;
      INSERT INTO clients(user_id,name,email,normalized_key)
      VALUES(NEW.user_id,NEW.client_name,NULLIF(NEW.client_email,''),client_key)
      ON CONFLICT(user_id,normalized_key) DO UPDATE
        SET name=EXCLUDED.name,
            email=COALESCE(EXCLUDED.email,clients.email),
            updated_at=NOW()
      RETURNING id INTO linked_client_id;
      NEW.client_id := linked_client_id;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await query('DROP TRIGGER IF EXISTS proposals_sync_client ON proposals');
  await query(`CREATE TRIGGER proposals_sync_client
    BEFORE INSERT OR UPDATE OF user_id,client_name,client_email ON proposals
    FOR EACH ROW EXECUTE FUNCTION dealdesk_sync_proposal_client()`);

  await query(`CREATE TABLE IF NOT EXISTS client_notes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    note TEXT NOT NULL CHECK(length(btrim(note)) BETWEEN 1 AND 10000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await query('CREATE INDEX IF NOT EXISTS client_notes_client_created_idx ON client_notes(user_id,client_id,created_at DESC)');
  await query(`CREATE TABLE IF NOT EXISTS client_contacts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    proposal_id UUID REFERENCES proposals(id) ON DELETE SET NULL,
    contact_type TEXT NOT NULL DEFAULT 'note' CHECK(contact_type IN ('call','email','meeting','message','note')),
    subject TEXT NOT NULL DEFAULT '',
    details TEXT NOT NULL DEFAULT '',
    contacted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await query('CREATE INDEX IF NOT EXISTS client_contacts_client_date_idx ON client_contacts(user_id,client_id,contacted_at DESC)');

  await query(`CREATE TABLE IF NOT EXISTS payment_milestones (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    proposal_id UUID NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
    title TEXT NOT NULL CHECK(length(btrim(title)) BETWEEN 1 AND 200),
    amount NUMERIC(14,2) NOT NULL CHECK(amount >= 0),
    currency TEXT NOT NULL CHECK(currency IN ('USD','EUR','GBP','INR')),
    due_date DATE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','cancelled')),
    paid_at TIMESTAMPTZ,
    note TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await query('CREATE INDEX IF NOT EXISTS payment_milestones_proposal_idx ON payment_milestones(user_id,proposal_id,due_date)');
  await query(`CREATE TABLE IF NOT EXISTS payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    proposal_id UUID NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
    milestone_id UUID REFERENCES payment_milestones(id) ON DELETE SET NULL,
    amount NUMERIC(14,2) NOT NULL CHECK(amount >= 0),
    currency TEXT NOT NULL CHECK(currency IN ('USD','EUR','GBP','INR')),
    payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
    payment_method TEXT NOT NULL DEFAULT '',
    reference TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'recorded' CHECK(status IN ('recorded','refunded')),
    note TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await query('CREATE INDEX IF NOT EXISTS payments_proposal_date_idx ON payments(user_id,proposal_id,payment_date DESC)');


  await query(`CREATE TABLE IF NOT EXISTS proposal_approvals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    proposal_id UUID NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
    approver_name TEXT NOT NULL,
    approver_email TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
    required BOOLEAN NOT NULL DEFAULT TRUE,
    revision_hash TEXT NOT NULL DEFAULT '',
    comment TEXT NOT NULL DEFAULT '',
    requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    responded_at TIMESTAMPTZ
  )`);
  // Additive migration for databases created before approvals were version-bound.
  await query("ALTER TABLE proposal_approvals ADD COLUMN IF NOT EXISTS revision_hash TEXT NOT NULL DEFAULT ''");
  await query('CREATE INDEX IF NOT EXISTS proposal_approvals_proposal_idx ON proposal_approvals(user_id,proposal_id,revision_hash,requested_at DESC)');

  await query(`CREATE TABLE IF NOT EXISTS proposal_revision_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    proposal_id UUID NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
    requester_name TEXT NOT NULL,
    requester_email TEXT NOT NULL DEFAULT '',
    message TEXT NOT NULL CHECK(length(btrim(message)) BETWEEN 1 AND 5000),
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','addressed','declined')),
    response_note TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    responded_at TIMESTAMPTZ
  )`);
  await query('CREATE INDEX IF NOT EXISTS proposal_revision_requests_proposal_idx ON proposal_revision_requests(user_id,proposal_id,created_at DESC)');

  // Snapshot the OLD draft before its editable content is changed. This trigger
  // covers both human REST edits and Claude MCP edits without changing either flow.
  await query(`CREATE OR REPLACE FUNCTION dealdesk_snapshot_draft_proposal() RETURNS trigger AS $$
    DECLARE next_version INTEGER;
    BEGIN
      IF OLD.status = 'draft' AND
        ROW(OLD.title,OLD.client_name,OLD.client_email,OLD.summary,OLD.sections,OLD.line_items,OLD.currency,OLD.valid_until,OLD.terms)
        IS DISTINCT FROM
        ROW(NEW.title,NEW.client_name,NEW.client_email,NEW.summary,NEW.sections,NEW.line_items,NEW.currency,NEW.valid_until,NEW.terms) THEN
        SELECT COALESCE(MAX(version_number),0)+1 INTO next_version
        FROM proposal_versions WHERE proposal_id=OLD.id;
        INSERT INTO proposal_versions(proposal_id,user_id,version_number,snapshot,actor)
        VALUES(OLD.id,OLD.user_id,next_version,to_jsonb(OLD),
          COALESCE(NULLIF(current_setting('dealdesk.actor',true),''),'system'));
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await query('DROP TRIGGER IF EXISTS proposals_snapshot_draft ON proposals');
  await query(`CREATE TRIGGER proposals_snapshot_draft
    BEFORE UPDATE ON proposals
    FOR EACH ROW EXECUTE FUNCTION dealdesk_snapshot_draft_proposal()`);
}
