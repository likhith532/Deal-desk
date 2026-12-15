import dotenv from 'dotenv';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const appDir=path.dirname(fileURLToPath(import.meta.url));
dotenv.config({path:path.resolve(appDir,'../../.env')});
import express from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import {initDb,query,uniqueSlug,withTransaction} from './db.js';
import {proposalSchema,responseSchema,templateSchema,totalOf} from './validation.js';
import {handleMcp} from './mcp.js';
import {registerRoadmapRoutes} from './roadmap-routes.js';
export const app=express();const port=Number(process.env.PORT||3000);const clientDist=path.resolve(appDir,'../../client/dist');app.disable('x-powered-by');app.use(cors({origin:process.env.NODE_ENV==='production'?false:true}));app.use(express.json({limit:'256kb',strict:true}));
app.use(['/api','/mcp'],(_req,res,next)=>{res.set({'Cache-Control':'no-store, no-cache, must-revalidate, private','Pragma':'no-cache','Expires':'0'});next();});
app.use('/mcp/:token',handleMcp);app.get('/healthz',async(_req,res)=>{try{await query('SELECT 1');res.json({status:'ok'});}catch{res.status(503).json({status:'unavailable'});}});
function asyncRoute(fn){return(req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);}
function auth(req,res,next){
 const header=req.get('authorization')||'';
 if(!header.startsWith('Bearer '))return res.status(401).json({error:'Sign in to access this workspace.'});
 let payload;
 try{payload=jwt.verify(header.slice(7),process.env.JWT_SECRET);}catch{return res.status(401).json({error:'Your session is invalid or expired. Please sign in again.'});}
 if(!payload?.sub)return res.status(401).json({error:'Your session is invalid. Please sign in again.'});
 query('SELECT id,name,email FROM users WHERE id=$1',[payload.sub]).then(r=>{
  if(!r.rowCount)return res.status(401).json({error:'Account not found. Please sign in again.'});
  req.user={sub:r.rows[0].id,name:r.rows[0].name,email:r.rows[0].email};next();
 }).catch(next);
}
function issueToken(user){return jwt.sign({sub:user.id},process.env.JWT_SECRET,{expiresIn:'7d'});}
app.post('/api/auth/register',asyncRoute(async(req,res)=>{
 const name=typeof req.body?.name==='string'?req.body.name.trim():'';
 const email=typeof req.body?.email==='string'?req.body.email.trim().toLowerCase():'';
 const password=typeof req.body?.password==='string'?req.body.password:'';
 if(name.length<2||name.length>100||!/^\S+@\S+\.\S+$/.test(email)||email.length>254||password.length<8||Buffer.byteLength(password,'utf8')>72)
  return res.status(400).json({error:'Enter a valid name, email address and password (8–72 bytes).'});
 const passwordHash=await bcrypt.hash(password,12);
 try{
  const created=await query('INSERT INTO users(name,email,password_hash,mcp_token) VALUES($1,$2,$3,$4) RETURNING id,name,email',[name,email,passwordHash,crypto.randomBytes(32).toString('hex')]);
  const user=created.rows[0];res.status(201).json({token:issueToken(user),user});
 }catch(error){if(error.code==='23505')return res.status(409).json({error:'An account with this email already exists.'});throw error;}
}));
app.post('/api/auth/login',asyncRoute(async(req,res)=>{
 const email=typeof req.body?.email==='string'?req.body.email.trim().toLowerCase():'';
 const password=typeof req.body?.password==='string'?req.body.password:'';
 const found=await query('SELECT id,name,email,password_hash FROM users WHERE email=$1',[email]);
 if(!found.rowCount||!found.rows[0].password_hash||!found.rows[0].password_hash.startsWith('$2'))
  return res.status(401).json({error:'Email or password is incorrect.'});
 const user=found.rows[0];if(!await bcrypt.compare(password,user.password_hash))return res.status(401).json({error:'Email or password is incorrect.'});
 res.json({token:issueToken(user),user:{id:user.id,name:user.name,email:user.email}});
}));
app.get('/api/auth/me',auth,asyncRoute(async(req,res)=>res.json({user:{id:req.user.sub,name:req.user.name,email:req.user.email}})));
function publicBase(req){return(process.env.BASE_URL||`${req.protocol}://${req.get('host')}`).replace(/\/$/,'');}function cleanProposal(row){return{...row,total:totalOf(row.line_items||[])};}async function ownedProposal(id,userId){const r=await query('SELECT * FROM proposals WHERE id=$1 AND user_id=$2',[id,userId]);return r.rows[0];}
app.get('/api/me',auth,asyncRoute(async(req,res)=>{const r=await query('SELECT id,name,email,mcp_token,created_at FROM users WHERE id=$1',[req.user.sub]);if(!r.rowCount)return res.status(401).json({error:'Account not found.'});const u=r.rows[0];res.json({id:u.id,name:u.name,email:u.email,mcp_url:`${publicBase(req)}/mcp/${u.mcp_token}`,created_at:u.created_at});}));
app.get('/api/templates',auth,asyncRoute(async(req,res)=>{const r=await query('SELECT * FROM proposal_templates WHERE user_id=$1 ORDER BY updated_at DESC',[req.user.sub]);res.json(r.rows);}));
app.get('/api/templates/:id',auth,asyncRoute(async(req,res)=>{const r=await query('SELECT * FROM proposal_templates WHERE id=$1 AND user_id=$2',[req.params.id,req.user.sub]);if(!r.rowCount)return res.status(404).json({error:'Template not found.'});res.json(r.rows[0]);}));
app.post('/api/templates',auth,asyncRoute(async(req,res)=>{const parsed=templateSchema.safeParse(req.body);if(!parsed.success)return res.status(400).json({error:'Check the template fields and try again.',details:parsed.error.issues.map(x=>({field:x.path.join('.'),message:x.message}))});const d=parsed.data;try{const r=await query('INSERT INTO proposal_templates(user_id,name,description,title,summary,sections,line_items,currency,terms) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *',[req.user.sub,d.name,d.description,d.title,d.summary,JSON.stringify(d.sections),JSON.stringify(d.line_items),d.currency,d.terms]);res.status(201).json(r.rows[0]);}catch(e){if(e.code==='23505')return res.status(409).json({error:'A template with this name already exists.'});throw e;}}));
app.put('/api/templates/:id',auth,asyncRoute(async(req,res)=>{const parsed=templateSchema.safeParse(req.body);if(!parsed.success)return res.status(400).json({error:'Check the template fields and try again.',details:parsed.error.issues.map(x=>({field:x.path.join('.'),message:x.message}))});const d=parsed.data;try{const r=await query('UPDATE proposal_templates SET name=$1,description=$2,title=$3,summary=$4,sections=$5,line_items=$6,currency=$7,terms=$8,updated_at=NOW() WHERE id=$9 AND user_id=$10 RETURNING *',[d.name,d.description,d.title,d.summary,JSON.stringify(d.sections),JSON.stringify(d.line_items),d.currency,d.terms,req.params.id,req.user.sub]);if(!r.rowCount)return res.status(404).json({error:'Template not found.'});res.json(r.rows[0]);}catch(e){if(e.code==='23505')return res.status(409).json({error:'A template with this name already exists.'});throw e;}}));
app.delete('/api/templates/:id',auth,asyncRoute(async(req,res)=>{const r=await query('DELETE FROM proposal_templates WHERE id=$1 AND user_id=$2 RETURNING id',[req.params.id,req.user.sub]);if(!r.rowCount)return res.status(404).json({error:'Template not found.'});res.status(204).end();}));
app.get('/api/proposals',auth,asyncRoute(async(req,res)=>{const r=await query(`SELECT p.*,COALESCE((SELECT SUM((x->>'quantity')::numeric*(x->>'unit_price')::numeric) FROM jsonb_array_elements(p.line_items) x),0) total FROM proposals p WHERE user_id=$1 ORDER BY updated_at DESC`,[req.user.sub]);res.json(r.rows.map(x=>({...x,total:Number(x.total)})));}));
app.post('/api/proposals',auth,asyncRoute(async(req,res)=>{const p=proposalSchema.safeParse(req.body);if(!p.success)return res.status(400).json({error:'Check the proposal fields and try again.',details:p.error.issues.map(x=>({field:x.path.join('.'),message:x.message}))});const d=p.data,slug=await uniqueSlug(d.title);const created=await withTransaction(async client=>{const r=await client.query(`INSERT INTO proposals(user_id,slug,title,client_name,client_email,summary,sections,line_items,currency,valid_until,terms,source) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'manual') RETURNING *`,[req.user.sub,slug,d.title,d.client_name,d.client_email||null,d.summary,JSON.stringify(d.sections),JSON.stringify(d.line_items),d.currency,d.valid_until||null,d.terms]);await client.query('INSERT INTO proposal_events(proposal_id,type,detail) VALUES($1,$2,$3)',[r.rows[0].id,'created',JSON.stringify({source:'manual'})]);return r.rows[0];});res.status(201).json(cleanProposal(created));}));
app.get('/api/proposals/:id',auth,asyncRoute(async(req,res)=>{const p=await ownedProposal(req.params.id,req.user.sub);if(!p)return res.status(404).json({error:'Proposal not found.'});const events=await query('SELECT id,type,detail,created_at FROM proposal_events WHERE proposal_id=$1 ORDER BY created_at DESC LIMIT 50',[p.id]);res.json({...cleanProposal(p),events:events.rows,public_url:p.published_at?`${publicBase(req)}/p/${p.slug}`:null});}));
app.put('/api/proposals/:id',auth,asyncRoute(async(req,res)=>{const p=await ownedProposal(req.params.id,req.user.sub);if(!p)return res.status(404).json({error:'Proposal not found.'});if(!['draft','published'].includes(p.status))return res.status(409).json({error:'Accepted or declined proposals are locked.'});const parsed=proposalSchema.safeParse(req.body);if(!parsed.success)return res.status(400).json({error:'Check the proposal fields and try again.',details:parsed.error.issues.map(x=>({field:x.path.join('.'),message:x.message}))});const d=parsed.data;const updated=await withTransaction(async client=>{await client.query("SELECT set_config('dealdesk.actor','human',true)");const r=await client.query(`UPDATE proposals SET title=$1,client_name=$2,client_email=$3,summary=$4,sections=$5,line_items=$6,currency=$7,valid_until=$8,terms=$9,updated_at=NOW() WHERE id=$10 AND user_id=$11 AND status IN ('draft','published') RETURNING *`,[d.title,d.client_name,d.client_email||null,d.summary,JSON.stringify(d.sections),JSON.stringify(d.line_items),d.currency,d.valid_until||null,d.terms,p.id,req.user.sub]);if(!r.rowCount)return null;await client.query('INSERT INTO proposal_events(proposal_id,type,detail) VALUES($1,$2,$3)',[p.id,'edited',JSON.stringify({source:'human'})]);return r.rows[0];});if(!updated)return res.status(409).json({error:'Proposal changed before it could be saved. Refresh and try again.'});res.json(cleanProposal(updated));}));
app.delete('/api/proposals/:id',auth,asyncRoute(async(req,res)=>{const p=await ownedProposal(req.params.id,req.user.sub);if(!p)return res.status(404).json({error:'Proposal not found.'});if(p.status!=='draft')return res.status(409).json({error:'Only draft proposals can be deleted.'});await query('DELETE FROM proposals WHERE id=$1 AND user_id=$2',[p.id,req.user.sub]);res.status(204).end();}));
app.post('/api/proposals/:id/publish',auth,asyncRoute(async(req,res)=>{
 const outcome=await withTransaction(async client=>{
  const current=await client.query(`SELECT p.*,
   md5(jsonb_build_object('title',p.title,'client_name',p.client_name,'client_email',p.client_email,'summary',p.summary,
    'sections',p.sections,'line_items',p.line_items,'currency',p.currency,'valid_until',p.valid_until,'terms',p.terms)::text) AS revision_hash
   FROM proposals p WHERE p.id=$1 AND p.user_id=$2 FOR UPDATE`,[req.params.id,req.user.sub]);
  if(!current.rowCount)return {kind:'not_found'};
  const p=current.rows[0];
  if(p.status!=='draft')return {kind:'not_draft'};
  const approvals=await client.query(`SELECT
    EXISTS(SELECT 1 FROM proposal_approvals WHERE proposal_id=$1 AND user_id=$2 AND required=true) AS has_required,
    COUNT(*) FILTER (WHERE required=true AND revision_hash=$3)::int AS current_required,
    COUNT(*) FILTER (WHERE required=true AND revision_hash=$3 AND status='approved')::int AS current_approved
   FROM proposal_approvals WHERE proposal_id=$1 AND user_id=$2`,[p.id,req.user.sub,p.revision_hash]);
  const gate=approvals.rows[0];
  if(gate.has_required && (gate.current_required===0 || gate.current_approved!==gate.current_required))
   return {kind:'approval_required'};
  const updated=await client.query(`UPDATE proposals SET status='published',published_at=NOW(),updated_at=NOW()
   WHERE id=$1 AND user_id=$2 AND status='draft' RETURNING *`,[p.id,req.user.sub]);
  if(!updated.rowCount)return {kind:'not_draft'};
  await client.query('INSERT INTO proposal_events(proposal_id,type,detail) VALUES($1,$2,$3)',[p.id,'published',JSON.stringify({by:'human'})]);
  return {kind:'published',proposal:updated.rows[0]};
 });
 if(outcome.kind==='not_found')return res.status(404).json({error:'Proposal not found.'});
 if(outcome.kind==='not_draft')return res.status(409).json({error:'Only a draft can be published.'});
 if(outcome.kind==='approval_required')return res.status(409).json({error:'Every required manager approval for the current proposal version must be approved. Request fresh approval after editing.'});
 const published=outcome.proposal;
 res.json({...cleanProposal(published),public_url:`${publicBase(req)}/p/${published.slug}`});
}));
app.post('/api/proposals/:id/unpublish',auth,asyncRoute(async(req,res)=>{const p=await ownedProposal(req.params.id,req.user.sub);if(!p)return res.status(404).json({error:'Proposal not found.'});if(p.status!=='published')return res.status(409).json({error:'Only a published proposal can be unpublished.'});const updated=await withTransaction(async client=>{const r=await client.query(`UPDATE proposals SET status='draft',updated_at=NOW() WHERE id=$1 AND user_id=$2 AND status='published' RETURNING *`,[p.id,req.user.sub]);if(!r.rowCount)return null;await client.query('INSERT INTO proposal_events(proposal_id,type,detail) VALUES($1,$2,$3)',[p.id,'unpublished',JSON.stringify({by:'human'})]);return r.rows[0];});if(!updated)return res.status(409).json({error:'Only a published proposal can be unpublished.'});res.json(cleanProposal(updated));}));
app.get('/api/public/:slug',asyncRoute(async(req,res)=>{const r=await query(`SELECT slug,title,client_name,summary,sections,line_items,currency,valid_until,terms,status,view_count,response_name,response_comment,responded_at,published_at,created_at FROM proposals WHERE slug=$1 AND status IN ('published','accepted','declined')`,[req.params.slug]);if(!r.rowCount)return res.status(404).json({error:'This proposal is not available.'});const p=r.rows[0];if(req.query.preview!=='1'&&p.status==='published'){const counted=await withTransaction(async client=>{const updated=await client.query("UPDATE proposals SET view_count=view_count+1 WHERE slug=$1 AND status='published' RETURNING id,view_count",[p.slug]);if(updated.rowCount)await client.query('INSERT INTO proposal_events(proposal_id,type,detail) VALUES($1,$2,$3)',[updated.rows[0].id,'viewed',JSON.stringify({})]);return updated.rows[0]||null;});if(counted)p.view_count=counted.view_count;}res.json(cleanProposal(p));}));
app.post('/api/public/:slug/respond',asyncRoute(async(req,res)=>{const d=responseSchema.safeParse(req.body);if(!d.success)return res.status(400).json({error:'Enter your name and choose accept or decline.'});const result=await withTransaction(async client=>{const r=await client.query(`UPDATE proposals SET status=$1,response_name=$2,response_comment=$3,responded_at=NOW(),updated_at=NOW() WHERE slug=$4 AND status='published' RETURNING id,status,response_name,response_comment,responded_at`,[d.data.action==='accept'?'accepted':'declined',d.data.name,d.data.comment||null,req.params.slug]);if(!r.rowCount)return null;await client.query('INSERT INTO proposal_events(proposal_id,type,detail) VALUES($1,$2,$3)',[r.rows[0].id,r.rows[0].status,JSON.stringify({name:d.data.name,comment:d.data.comment||''})]);return r.rows[0];});if(!result)return res.status(409).json({error:'This proposal has already received a response or is no longer available.'});res.json({success:true,status:result.status,response_name:result.response_name,responded_at:result.responded_at});}));
app.put('/api/proposals/:id/follow-up',auth,asyncRoute(async(req,res)=>{
 const p=await ownedProposal(req.params.id,req.user.sub);
 if(!p)return res.status(404).json({error:'Proposal not found.'});
 if(p.status!=='published')return res.status(409).json({error:'Follow-ups can only be scheduled for published proposals.'});
 const raw=req.body?.follow_up_at;
 const note=typeof req.body?.follow_up_note==='string'?req.body.follow_up_note.trim():'';
 if(note.length>1000)return res.status(400).json({error:'Follow-up note must be 1,000 characters or fewer.'});
 let when=null;
 if(raw!==null&&raw!==''&&raw!==undefined){when=new Date(raw);if(Number.isNaN(when.getTime()))return res.status(400).json({error:'Choose a valid follow-up date and time.'});}
 const eventType=when?'follow_up_scheduled':'follow_up_cleared';
 const updated=await withTransaction(async client=>{const r=await client.query('UPDATE proposals SET follow_up_at=$1,follow_up_note=$2,updated_at=NOW() WHERE id=$3 AND user_id=$4 AND status=\'published\' RETURNING id,status,follow_up_at,follow_up_note',[when,note,p.id,req.user.sub]);if(!r.rowCount)return null;await client.query('INSERT INTO proposal_events(proposal_id,type,detail) VALUES($1,$2,$3)',[p.id,'edited',JSON.stringify({source:'human',change:eventType,follow_up_at:when,follow_up_note:note})]);return r.rows[0];});
 if(!updated)return res.status(409).json({error:'Proposal is no longer published.'});
 res.json(updated);
}));
app.get('/api/activity',auth,asyncRoute(async(req,res)=>{
 const limit=Math.min(100,Math.max(1,Number.parseInt(req.query.limit,10)||50));
 const r=await query(`SELECT e.id,e.type,e.detail,e.created_at,p.id AS proposal_id,p.title,p.client_name,p.status
 FROM proposal_events e JOIN proposals p ON p.id=e.proposal_id
 WHERE p.user_id=$1 ORDER BY e.created_at DESC LIMIT $2`,[req.user.sub,limit]);
 res.json(r.rows);
}));
app.get('/api/notifications',auth,asyncRoute(async(req,res)=>{
 const r=await query(`SELECT * FROM (
  SELECT 'claude_draft'::text AS type,p.id AS proposal_id,p.title,p.client_name,
   'A Claude-created draft is ready for your review.'::text AS message,p.created_at AS happened_at
  FROM proposals p WHERE p.user_id=$1 AND p.source='claude' AND p.status='draft'
  UNION ALL
  SELECT 'follow_up_due',p.id,p.title,p.client_name,
   COALESCE(NULLIF(p.follow_up_note,''),'A scheduled client follow-up is due.') ,p.follow_up_at
  FROM proposals p WHERE p.user_id=$1 AND p.status='published' AND p.follow_up_at IS NOT NULL AND p.follow_up_at<=NOW()
  UNION ALL
  SELECT 'client_response',p.id,p.title,p.client_name,
   CASE WHEN p.status='accepted' THEN 'The client accepted this proposal.' ELSE 'The client declined this proposal.' END,p.responded_at
  FROM proposals p WHERE p.user_id=$1 AND p.status IN ('accepted','declined') AND p.responded_at>=NOW()-INTERVAL '14 days'
 ) items ORDER BY happened_at DESC LIMIT 50`,[req.user.sub]);
 res.json(r.rows);
}));
registerRoadmapRoutes(app,{auth,asyncRoute,query,withTransaction,publicBase});
app.use(express.static(clientDist,{index:false,maxAge:'1h'}));app.get('*',(req,res,next)=>{if(req.path.startsWith('/api/')||req.path.startsWith('/mcp/'))return next();res.sendFile(path.join(clientDist,'index.html'));});app.use((err,_req,res,_next)=>{console.error(err);if(res.headersSent)return;res.status(500).json({error:'Something went wrong. Please try again.'});});
if(!process.env.JWT_SECRET||process.env.JWT_SECRET.length<32)throw new Error('JWT_SECRET must be configured with at least 32 characters.');
if(process.env.NODE_ENV!=='test'){await initDb();app.listen(port,()=>console.log(`DealDesk listening on port ${port}`));}
