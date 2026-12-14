import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { query, uniqueSlug, withTransaction } from './db.js';
import { proposalSchema, totalOf } from './validation.js';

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
