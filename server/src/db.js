import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { initRoadmapDb } from './roadmap-db.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../.env') });
const { Pool } = pg;
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');

// Neon and other managed PostgreSQL providers commonly append sslmode=require.
// Remove that legacy libpq flag and configure TLS explicitly so certificate
// verification is enabled instead of silently accepting any server certificate.
function databaseConnectionString(value) {
  const url = new URL(value);
  url.searchParams.delete('sslmode');
  return url.toString();
}

const productionTls = process.env.NODE_ENV === 'production'
  ? { rejectUnauthorized: true }
  : undefined;

export const pool = new Pool({
  connectionString: databaseConnectionString(process.env.DATABASE_URL),
  ssl: productionTls,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

export const query = (text, params) => pool.query(text, params);

export async function withTransaction(work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (rollbackError) {
      console.error('Database rollback failed:', rollbackError);
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function initDb() {
  await query(`CREATE TABLE IF NOT EXISTS users(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),name TEXT NOT NULL,email TEXT NOT NULL UNIQUE,password_hash TEXT NOT NULL,mcp_token TEXT NOT NULL UNIQUE,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await query(`CREATE TABLE IF NOT EXISTS proposals(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,slug TEXT NOT NULL UNIQUE,title TEXT NOT NULL,client_name TEXT NOT NULL,client_email TEXT,summary TEXT NOT NULL DEFAULT '',sections JSONB NOT NULL DEFAULT '[]'::jsonb,line_items JSONB NOT NULL DEFAULT '[]'::jsonb,currency TEXT NOT NULL DEFAULT 'USD',valid_until DATE,terms TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN('draft','published','accepted','declined')),source TEXT NOT NULL DEFAULT 'manual' CHECK(source IN('claude','manual')),view_count INTEGER NOT NULL DEFAULT 0,response_name TEXT,response_comment TEXT,responded_at TIMESTAMPTZ,published_at TIMESTAMPTZ,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await query(`ALTER TABLE proposals ADD COLUMN IF NOT EXISTS follow_up_at TIMESTAMPTZ`);
  await query(`ALTER TABLE proposals ADD COLUMN IF NOT EXISTS follow_up_note TEXT NOT NULL DEFAULT ''`);
  await query(`CREATE TABLE IF NOT EXISTS proposal_events(id BIGSERIAL PRIMARY KEY,proposal_id UUID NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,type TEXT NOT NULL CHECK(type IN('created','edited','published','viewed','accepted','declined','unpublished','deleted')),detail JSONB NOT NULL DEFAULT '{}'::jsonb,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await query(`CREATE TABLE IF NOT EXISTS proposal_templates(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,name TEXT NOT NULL,description TEXT NOT NULL DEFAULT '',title TEXT NOT NULL DEFAULT '',summary TEXT NOT NULL DEFAULT '',sections JSONB NOT NULL DEFAULT '[]'::jsonb,line_items JSONB NOT NULL DEFAULT '[]'::jsonb,currency TEXT NOT NULL DEFAULT 'INR' CHECK(currency IN('USD','EUR','GBP','INR')),terms TEXT NOT NULL DEFAULT '',created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await query('CREATE UNIQUE INDEX IF NOT EXISTS proposal_templates_user_name_idx ON proposal_templates(user_id,LOWER(name))');
  await query('CREATE INDEX IF NOT EXISTS proposal_templates_user_updated_idx ON proposal_templates(user_id,updated_at DESC)');
  await query('CREATE INDEX IF NOT EXISTS proposals_user_updated_idx ON proposals(user_id,updated_at DESC)');
  await query('CREATE INDEX IF NOT EXISTS events_proposal_created_idx ON proposal_events(proposal_id,created_at DESC)');
  await query('CREATE INDEX IF NOT EXISTS proposals_user_follow_up_idx ON proposals(user_id,follow_up_at) WHERE follow_up_at IS NOT NULL');

  await initRoadmapDb(query);

  if (String(process.env.SEED_DEMO).toLowerCase() === 'true') {
    const exists = await query('SELECT id FROM users WHERE email=$1', ['demo@dealdesk.app']);
    if (!exists.rowCount) {
      const pass = await bcrypt.hash('demo1234', 12);
      const created = await query('INSERT INTO users(name,email,password_hash,mcp_token) VALUES($1,$2,$3,$4) RETURNING id', ['Demo User', 'demo@dealdesk.app', pass, crypto.randomBytes(32).toString('hex')]);
      const demoId = created.rows[0].id;
      const demoSlug = await uniqueSlug('Acme Co website redesign');
      const seeded = await query(`INSERT INTO proposals(user_id,slug,title,client_name,client_email,summary,sections,line_items,currency,valid_until,terms,status,source) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'USD',CURRENT_DATE+INTERVAL '14 days',$9,'draft','manual') RETURNING id`, [demoId, demoSlug, 'Website redesign proposal', 'Acme Co', 'hello@acme.example', 'A four-week redesign to clarify the Acme Co story, improve conversion and deliver a responsive, accessible website.', JSON.stringify([{heading:'Discovery and UX',body:'Stakeholder kickoff, audience review, information architecture and wireframes.'},{heading:'Visual design',body:'A responsive visual direction, design system and polished page designs.'},{heading:'Development and launch',body:'Build, quality assurance, accessibility checks and handover.'}]), JSON.stringify([{description:'Discovery and UX',quantity:1,unit_price:900},{description:'Visual design',quantity:1,unit_price:1200},{description:'Responsive development',quantity:1,unit_price:2000},{description:'QA and launch',quantity:1,unit_price:400}]), '50% to begin, 50% on approval. Includes two revision rounds per milestone. Changes outside the agreed scope will be estimated separately.']);
      await query('INSERT INTO proposal_events(proposal_id,type,detail) VALUES($1,$2,$3)', [seeded.rows[0].id, 'created', JSON.stringify({source:'manual',demo:true})]);
    }
  }
}

export function slugify(s = 'proposal') {
  return s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 45) || 'proposal';
}

export async function uniqueSlug(title) {
  for (let i = 0; i < 5; i++) {
    const slug = `${slugify(title)}-${crypto.randomBytes(3).toString('hex')}`;
    const r = await query('SELECT 1 FROM proposals WHERE slug=$1', [slug]);
    if (!r.rowCount) return slug;
  }
  throw new Error('Could not allocate a unique proposal link.');
}
