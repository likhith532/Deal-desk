import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { query, uniqueSlug, withTransaction } from './db.js';
import { proposalSchema, templateSchema, totalOf } from './validation.js';

const text = value => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] });
const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

function makeServer(user) {
  const server = new McpServer({ name: 'DealDesk', version: '1.0.0' });
  server.registerTool('create_proposal', {
    title: 'Create a proposal draft',
    description: 'Create a DealDesk proposal as a DRAFT. You (Claude) must write the complete proposal content yourself: summary, section headings and bodies, priced line items, and terms. This app has no AI and will not generate or improve content. A human must review and publish the draft in DealDesk; there is intentionally no publish tool.',
    inputSchema: {
      title: z.string().min(1).max(200), client_name: z.string().min(1).max(160), client_email: z.string().email().optional(),
      summary: z.string().max(10000), sections: z.array(z.object({ heading: z.string().min(1).max(160), body: z.string().min(1).max(10000) })).max(30),
      line_items: z.array(z.object({ description: z.string().min(1).max(300), quantity: z.number().positive(), unit_price: z.number().min(0) })).max(100),
      currency: z.enum(['USD','EUR','GBP','INR']), valid_until: dateString.optional(), terms: z.string().max(10000).optional()
    }
  }, async input => {
    const data = proposalSchema.parse({ ...input, summary: input.summary ?? '', sections: input.sections ?? [], line_items: input.line_items ?? [], currency: input.currency ?? 'USD', terms: input.terms ?? '' });
    const slug = await uniqueSlug(data.title);
    const proposal = await withTransaction(async client => {
      const inserted = await client.query(
        `INSERT INTO proposals(user_id,slug,title,client_name,client_email,summary,sections,line_items,currency,valid_until,terms,status,source)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'draft','claude') RETURNING *`,
        [user.id,slug,data.title,data.client_name,data.client_email || null,data.summary,JSON.stringify(data.sections),JSON.stringify(data.line_items),data.currency,data.valid_until || null,data.terms]
      );
      const created = inserted.rows[0];
      await client.query('INSERT INTO proposal_events(proposal_id,type,detail) VALUES($1,$2,$3)', [created.id,'created',JSON.stringify({source:'claude'})]);
      return created;
    });
    const base = (process.env.BASE_URL || '').replace(/\/$/, '');
    return text({ success: true, message: 'Proposal saved as a draft. A person must review and publish it.', proposal: { ...proposal, total: totalOf(proposal.line_items || []) }, id: proposal.id, title: proposal.title, status: proposal.status, editor_url: `${base}/proposals/${proposal.id}` });
  });

  server.registerTool('update_proposal', {
    title: 'Update a draft proposal',
    description: 'Update fields on a DealDesk proposal that is still a DRAFT. Claude must provide the full text for every field it changes. Published or responded proposals cannot be edited through this tool. This tool cannot publish.',
    inputSchema: {
      id: z.string().uuid(), title: z.string().min(1).max(200).optional(), client_name: z.string().min(1).max(160).optional(),
      client_email: z.string().email().optional().nullable(), summary: z.string().max(10000).optional(),
      sections: z.array(z.object({heading:z.string().min(1).max(160),body:z.string().min(1).max(10000)})).max(30).optional(),
      line_items: z.array(z.object({description:z.string().min(1).max(300),quantity:z.number().positive(),unit_price:z.number().min(0)})).max(100).optional(),
      currency: z.enum(['USD','EUR','GBP','INR']).optional(), valid_until: dateString.nullable().optional(), terms: z.string().max(10000).optional()
    }
  }, async ({id,...changes}) => {
    const allowed = Object.keys(changes).filter(k => changes[k] !== undefined);
    if (!allowed.length) return text({success:false,error:'No proposal fields were supplied.'});
    const cols = {title:'title',client_name:'client_name',client_email:'client_email',summary:'summary',sections:'sections',line_items:'line_items',currency:'currency',valid_until:'valid_until',terms:'terms'};
    const vals=[]; const sets=[];
    for (const key of allowed) {
      vals.push(['sections','line_items'].includes(key) ? JSON.stringify(changes[key]) : changes[key]);
      sets.push(`${cols[key]}=$${vals.length}${['sections','line_items'].includes(key) ? '::jsonb' : ''}`);
    }
    vals.push(id,user.id);
    const updated = await withTransaction(async client => {
      await client.query("SELECT set_config('dealdesk.actor','claude',true)");
      const result = await client.query(`UPDATE proposals SET ${sets.join(',')},updated_at=NOW() WHERE id=$${vals.length-1} AND user_id=$${vals.length} AND status='draft' RETURNING *`, vals);
      if (!result.rows.length) return null;
      await client.query('INSERT INTO proposal_events(proposal_id,type,detail) VALUES($1,$2,$3)',[id,'edited',JSON.stringify({source:'claude',fields:allowed})]);
      return result.rows[0];
    });
    if (!updated) return text({success:false,error:'Draft not found, or it is no longer editable.'});
    return text({success:true,message:'Proposal draft updated.',proposal:{...updated,total:totalOf(updated.line_items||[])},editor_url:`${(process.env.BASE_URL||'').replace(/\/$/,'')}/proposals/${updated.id}`});
  });

  server.registerTool('list_proposals', {
    title: 'List proposals', description: 'List the authenticated DealDesk user\'s proposals. Returns proposal id, title, client, status, view count, and total. No proposal content is generated.',
    inputSchema: { status: z.enum(['draft','published','accepted','declined']).optional() }
  }, async ({status}) => {
    const {rows} = await query(`SELECT id,title,client_name AS client,status,view_count,source,created_at,updated_at,published_at,valid_until,follow_up_at,follow_up_note,
      COALESCE((SELECT SUM((x->>'quantity')::numeric*(x->>'unit_price')::numeric) FROM jsonb_array_elements(line_items) x),0) AS total,currency
      FROM proposals WHERE user_id=$1 AND ($2::text IS NULL OR status=$2) ORDER BY updated_at DESC LIMIT 100`, [user.id,status || null]);
    return text(rows.map(r=>({...r,total:Number(r.total)})));
  });

  server.registerTool('get_proposal', {
    title: 'Get proposal details', description: 'Retrieve one of the authenticated user\'s full proposals, including its response and recent activity events. This tool does not write or publish anything.',
    inputSchema: { id: z.string().uuid() }
  }, async ({id}) => {
    const {rows} = await query('SELECT id,title,client_name,client_email,summary,sections,line_items,currency,valid_until,terms,status,source,view_count,response_name,response_comment,responded_at,published_at,follow_up_at,follow_up_note,created_at,updated_at FROM proposals WHERE id=$1 AND user_id=$2',[id,user.id]);
    if (!rows.length) return text({success:false,error:'Proposal not found.'});
    const events = await query('SELECT type,detail,created_at FROM proposal_events WHERE proposal_id=$1 ORDER BY created_at DESC LIMIT 20',[id]);
    return text({proposal:rows[0],total:totalOf(rows[0].line_items || []),events:events.rows});
  });

  // Additive roadmap tools. The original four proposal tools above remain unchanged.
  server.registerTool('list_templates', { title:'List proposal templates', description:'List reusable proposal templates in this workspace.', inputSchema:{} }, async () => {
    const result=await query('SELECT id,name,description,title,currency,created_at,updated_at FROM proposal_templates WHERE user_id=$1 ORDER BY updated_at DESC',[user.id]);
    return text(result.rows);
  });
  server.registerTool('create_template', { title:'Create proposal template', description:'Save reusable proposal content as a template; this does not create or publish a proposal.', inputSchema:{
    name:z.string().min(1).max(120),description:z.string().max(500).optional(),title:z.string().max(200).optional(),summary:z.string().max(10000).optional(),
    sections:z.array(z.object({heading:z.string().min(1).max(160),body:z.string().max(10000)})).max(30).optional(),
    line_items:z.array(z.object({description:z.string().min(1).max(300),quantity:z.number().positive(),unit_price:z.number().min(0)})).max(100).optional(),
    currency:z.enum(['USD','EUR','GBP','INR']).optional(),terms:z.string().max(10000).optional()
  }}, async input => {
    const d=templateSchema.parse(input);
    const result=await query('INSERT INTO proposal_templates(user_id,name,description,title,summary,sections,line_items,currency,terms) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *',[user.id,d.name,d.description,d.title,d.summary,JSON.stringify(d.sections),JSON.stringify(d.line_items),d.currency,d.terms]);
    return text({success:true,template:result.rows[0]});
  });
  server.registerTool('get_template', { title:'Get proposal template', description:'Read one saved template in this workspace.', inputSchema:{id:z.string().uuid()} }, async({id}) => {
    const result=await query('SELECT * FROM proposal_templates WHERE id=$1 AND user_id=$2',[id,user.id]);
    return text(result.rowCount?result.rows[0]:{success:false,error:'Template not found.'});
  });
  server.registerTool('update_template', { title:'Update proposal template', description:'Update one saved template without changing existing proposals.', inputSchema:{
    id:z.string().uuid(),name:z.string().min(1).max(120),description:z.string().max(500).optional(),title:z.string().max(200).optional(),
    summary:z.string().max(10000).optional(),sections:z.array(z.object({heading:z.string().min(1).max(160),body:z.string().max(10000)})).max(30).optional(),
    line_items:z.array(z.object({description:z.string().min(1).max(300),quantity:z.number().positive(),unit_price:z.number().min(0)})).max(100).optional(),
    currency:z.enum(['USD','EUR','GBP','INR']).optional(),terms:z.string().max(10000).optional()
  }}, async({id,...input}) => {
    const d=templateSchema.parse(input);
    const result=await query('UPDATE proposal_templates SET name=$1,description=$2,title=$3,summary=$4,sections=$5,line_items=$6,currency=$7,terms=$8,updated_at=NOW() WHERE id=$9 AND user_id=$10 RETURNING *',[d.name,d.description,d.title,d.summary,JSON.stringify(d.sections),JSON.stringify(d.line_items),d.currency,d.terms,id,user.id]);
    return text(result.rowCount?{success:true,template:result.rows[0]}:{success:false,error:'Template not found.'});
  });
  server.registerTool('delete_template', { title:'Delete proposal template', description:'Delete a saved template; existing proposals are not changed.', inputSchema:{id:z.string().uuid()} }, async({id}) => {
    const result=await query('DELETE FROM proposal_templates WHERE id=$1 AND user_id=$2 RETURNING id',[id,user.id]);
    return text({success:!!result.rowCount,id});
  });
  server.registerTool('list_proposal_versions', { title:'List proposal versions', description:'List immutable snapshots captured before draft edits.', inputSchema:{proposal_id:z.string().uuid()} }, async({proposal_id}) => {
    const owned=await query('SELECT id FROM proposals WHERE id=$1 AND user_id=$2',[proposal_id,user.id]);
    if(!owned.rowCount)return text({success:false,error:'Proposal not found.'});
    const result=await query('SELECT id,version_number,actor,created_at FROM proposal_versions WHERE proposal_id=$1 AND user_id=$2 ORDER BY version_number DESC',[proposal_id,user.id]);
    return text(result.rows);
  });
  server.registerTool('get_proposal_version', { title:'Get proposal version', description:'Read one historical proposal snapshot.', inputSchema:{proposal_id:z.string().uuid(),version_id:z.string().uuid()} }, async({proposal_id,version_id}) => {
    const result=await query('SELECT id,version_number,actor,created_at,snapshot FROM proposal_versions WHERE id=$1 AND proposal_id=$2 AND user_id=$3',[version_id,proposal_id,user.id]);
    return text(result.rowCount?result.rows[0]:{success:false,error:'Proposal version not found.'});
  });
  server.registerTool('list_clients', { title:'List CRM clients', description:'List client profiles in this workspace, with proposal and note counts.', inputSchema:{} }, async() => {
    const result=await query('SELECT c.id,c.name,c.email,c.company,c.phone,c.updated_at,COUNT(DISTINCT p.id)::int AS proposal_count,COUNT(DISTINCT n.id)::int AS note_count FROM clients c LEFT JOIN proposals p ON p.client_id=c.id AND p.user_id=c.user_id LEFT JOIN client_notes n ON n.client_id=c.id AND n.user_id=c.user_id WHERE c.user_id=$1 GROUP BY c.id ORDER BY c.updated_at DESC',[user.id]);
    return text(result.rows);
  });
  server.registerTool('get_client_history', { title:'Get client history', description:'Read a client profile, proposal history, notes and contact history.', inputSchema:{client_id:z.string().uuid()} }, async({client_id}) => {
    const client=await query('SELECT * FROM clients WHERE id=$1 AND user_id=$2',[client_id,user.id]);
    if(!client.rowCount)return text({success:false,error:'Client not found.'});
    const [proposals,notes,contacts]=await Promise.all([
      query('SELECT id,title,status,currency,updated_at FROM proposals WHERE client_id=$1 AND user_id=$2 ORDER BY updated_at DESC',[client_id,user.id]),
      query('SELECT id,note,created_at FROM client_notes WHERE client_id=$1 AND user_id=$2 ORDER BY created_at DESC',[client_id,user.id]),
      query('SELECT id,contact_type,subject,details,contacted_at FROM client_contacts WHERE client_id=$1 AND user_id=$2 ORDER BY contacted_at DESC',[client_id,user.id])
    ]);
    return text({client:client.rows[0],proposals:proposals.rows,notes:notes.rows,contacts:contacts.rows});
  });
  server.registerTool('list_payment_milestones', { title:'List payment milestones', description:'Read payment tracking records; this tool does not collect or transfer money.', inputSchema:{proposal_id:z.string().uuid()} }, async({proposal_id}) => {
    const owned=await query('SELECT id FROM proposals WHERE id=$1 AND user_id=$2',[proposal_id,user.id]);
    if(!owned.rowCount)return text({success:false,error:'Proposal not found.'});
    const result=await query('SELECT * FROM payment_milestones WHERE proposal_id=$1 AND user_id=$2 ORDER BY due_date NULLS LAST,created_at',[proposal_id,user.id]);
    return text(result.rows);
  });
  server.registerTool('create_payment_milestone', { title:'Create payment milestone', description:'Record an expected payment milestone. No payment is collected.', inputSchema:{
    proposal_id:z.string().uuid(),title:z.string().min(1).max(200),amount:z.number().min(0),currency:z.enum(['USD','EUR','GBP','INR']).optional(),due_date:dateString.optional(),note:z.string().max(2000).optional()
  }}, async input => {
    const owned=await query('SELECT id,currency FROM proposals WHERE id=$1 AND user_id=$2',[input.proposal_id,user.id]);
    if(!owned.rowCount)return text({success:false,error:'Proposal not found.'});
    const result=await query('INSERT INTO payment_milestones(user_id,proposal_id,title,amount,currency,due_date,note) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',[user.id,input.proposal_id,input.title,input.amount,input.currency||owned.rows[0].currency,input.due_date||null,input.note||'']);
    return text({success:true,milestone:result.rows[0]});
  });
  server.registerTool('list_follow_ups', { title:'List scheduled follow-ups', description:'List published proposals with scheduled human follow-up dates and notes.', inputSchema:{} }, async() => {
    const result=await query("SELECT id,title,client_name,client_email,follow_up_at,follow_up_note,status FROM proposals WHERE user_id=$1 AND status='published' AND follow_up_at IS NOT NULL ORDER BY follow_up_at ASC",[user.id]);
    return text(result.rows);
  });
  server.registerTool('schedule_follow_up', { title:'Schedule proposal follow-up', description:'Set a reminder date on a published proposal. It does not send client messages.', inputSchema:{
    proposal_id:z.string().uuid(),follow_up_at:z.string().datetime(),follow_up_note:z.string().max(1000).optional()
  }}, async({proposal_id,follow_up_at,follow_up_note}) => {
    const result=await withTransaction(async client=>{
      const updated=await client.query("UPDATE proposals SET follow_up_at=$1,follow_up_note=$2,updated_at=NOW() WHERE id=$3 AND user_id=$4 AND status='published' RETURNING id,title,follow_up_at,follow_up_note",[follow_up_at,follow_up_note||'',proposal_id,user.id]);
      if(updated.rowCount)await client.query('INSERT INTO proposal_events(proposal_id,type,detail) VALUES($1,$2,$3)',[proposal_id,'edited',JSON.stringify({source:'claude',change:'follow_up_scheduled'})]);
      return updated.rows[0];
    });
    return text(result?{success:true,follow_up:result}:{success:false,error:'Published proposal not found.'});
  });


  server.registerTool('list_payments', {
    title:'List recorded payments',
    description:'List manually recorded payments for proposals in this workspace. This tool does not collect or transfer money.',
    inputSchema:{proposal_id:z.string().uuid().optional()}
  },async({proposal_id})=>{
    const result=await query('SELECT pay.id,pay.proposal_id,pay.milestone_id,pay.amount,pay.currency,pay.payment_date,pay.payment_method,pay.reference,pay.status,pay.note,p.title AS proposal_title,p.client_name FROM payments pay JOIN proposals p ON p.id=pay.proposal_id WHERE pay.user_id=$1 AND ($2::uuid IS NULL OR pay.proposal_id=$2) ORDER BY pay.payment_date DESC,pay.created_at DESC',[user.id,proposal_id||null]);
    return text(result.rows);
  });
  server.registerTool('record_payment', {
    title:'Record a payment',
    description:'Record a payment that was received outside DealDesk. This is bookkeeping only and does not charge a client or invoke a payment gateway.',
    inputSchema:{
      proposal_id:z.string().uuid(),milestone_id:z.string().uuid().optional(),amount:z.number().min(0),
      currency:z.enum(['USD','EUR','GBP','INR']).optional(),payment_date:dateString.optional(),
      payment_method:z.string().max(80).optional(),reference:z.string().max(200).optional(),note:z.string().max(2000).optional()
    }
  },async input=>{
    const owned=await query('SELECT id,currency FROM proposals WHERE id=$1 AND user_id=$2',[input.proposal_id,user.id]);
    if(!owned.rowCount)return text({success:false,error:'Proposal not found.'});
    if(input.milestone_id){const m=await query('SELECT id FROM payment_milestones WHERE id=$1 AND proposal_id=$2 AND user_id=$3',[input.milestone_id,input.proposal_id,user.id]);if(!m.rowCount)return text({success:false,error:'Payment milestone not found for this proposal.'});}
    const result=await query('INSERT INTO payments(user_id,proposal_id,milestone_id,amount,currency,payment_date,payment_method,reference,note) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *',[user.id,input.proposal_id,input.milestone_id||null,input.amount,input.currency||owned.rows[0].currency,input.payment_date||new Date().toISOString().slice(0,10),input.payment_method||'',input.reference||'',input.note||'']);
    return text({success:true,payment:result.rows[0]});
  });
  server.registerTool('update_payment_status', {
    title:'Update recorded payment status',
    description:'Mark a previously recorded payment as recorded or refunded. This only updates bookkeeping status.',
    inputSchema:{id:z.string().uuid(),status:z.enum(['recorded','refunded']),note:z.string().max(2000).optional()}
  },async({id,status,note})=>{
    const result=await query('UPDATE payments SET status=$1,note=$2,updated_at=NOW() WHERE id=$3 AND user_id=$4 RETURNING *',[status,note||'',id,user.id]);
    return text(result.rowCount?{success:true,payment:result.rows[0]}:{success:false,error:'Payment record not found.'});
  });

  return server;
}

export async function handleMcp(req,res) {
  const auth = await query('SELECT id,name,email FROM users WHERE mcp_token=$1',[req.params.token]);
  if (!auth.rowCount) return res.status(401).json({error:'Invalid MCP token.'});
  if (req.method === 'GET' || req.method === 'DELETE') return res.status(405).set('Allow','POST').json({error:'Method not allowed.'});
  if (req.method !== 'POST') return res.status(405).set('Allow','POST').json({error:'Method not allowed.'});
  const user = auth.rows[0];
  if (req.body?.method === 'initialize' && !isInitializeRequest(req.body)) return res.status(400).json({error:'Invalid MCP initialization request.'});
  const transport = new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
  const server = makeServer(user);
  res.on('close',()=>{transport.close();server.close();});
  try { await server.connect(transport); await transport.handleRequest(req,res,req.body); }
  catch(error) { console.error('MCP request failed:',error); if(!res.headersSent)res.status(500).json({error:'MCP request failed.'}); }
}
