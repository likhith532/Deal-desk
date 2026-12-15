import crypto from 'node:crypto';

const hashToken = token => crypto.createHash('sha256').update(token).digest('hex');
const asText = value => String(value ?? '').trim();

function pdfEscape(value) {
  return String(value ?? '').normalize('NFKD').replace(/[^\x20-\x7E]/g, '?').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}
function proposalPdf(proposal, milestones = [], payments = []) {
  const lines = [
    'DEALDESK PROPOSAL',
    '',
    'Title: ' + proposal.title,
    'Prepared for: ' + proposal.client_name,
    'Status: ' + proposal.status,
    'Currency: ' + proposal.currency,
    '',
    'SUMMARY',
    proposal.summary || 'No summary provided.',
    '',
    'SCOPE AND DELIVERABLES'
  ];
  for (const section of proposal.sections || []) lines.push(section.heading, section.body, '');
  lines.push('PRICING');
  for (const item of proposal.line_items || []) {
    const amount = Number(item.quantity) * Number(item.unit_price);
    lines.push(`${item.description} | Qty ${item.quantity} | ${proposal.currency} ${Number(item.unit_price).toFixed(2)} | ${proposal.currency} ${amount.toFixed(2)}`);
  }
  const total = (proposal.line_items || []).reduce((sum, item) => sum + Number(item.quantity) * Number(item.unit_price), 0);
  lines.push('', 'TOTAL: ' + proposal.currency + ' ' + total.toFixed(2));
  if (proposal.valid_until) lines.push('Valid until: ' + String(proposal.valid_until).slice(0, 10));
  if (proposal.terms) lines.push('', 'TERMS AND CONDITIONS', proposal.terms);
  if (milestones.length) {
    lines.push('', 'PAYMENT MILESTONES');
    for (const m of milestones) lines.push(`${m.title} | ${m.currency} ${Number(m.amount).toFixed(2)} | ${m.status} | Due: ${m.due_date || 'Not set'}`);
  }
  if (payments.length) {
    lines.push('', 'RECORDED PAYMENTS');
    for (const p of payments) lines.push(p.currency + ' ' + Number(p.amount).toFixed(2) + ' | ' + p.status + ' | Date: ' + p.payment_date + ' | ' + (p.payment_method || 'Not specified'));
  }
  const wrapped = [];
  for (const raw of lines) {
    const value = String(raw);
    if (!value) { wrapped.push(''); continue; }
    for (let i = 0; i < value.length; i += 92) wrapped.push(value.slice(i, i + 92));
  }
  const pages = [];
  for (let i = 0; i < wrapped.length; i += 48) pages.push(wrapped.slice(i, i + 48));
  if (!pages.length) pages.push(['DEALDESK PROPOSAL']);
  const objects = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  const pageRefs = [];
  pages.forEach((page, index) => {
    const pageId = 4 + index * 2;
    const streamId = pageId + 1;
    pageRefs.push(pageId + ' 0 R');
    const commands = ['BT', '/F1 10 Tf', '50 790 Td', '14 TL'];
    page.forEach(line => commands.push('(' + pdfEscape(line) + ') Tj', 'T*'));
    commands.push('ET');
    const stream = commands.join('\n');
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${streamId} 0 R >>`;
    objects[streamId] = `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`;
  });
  objects[2] = `<< /Type /Pages /Kids [${pageRefs.join(' ')}] /Count ${pages.length} >>`;
  let output = '%PDF-1.4\n';
  const offsets = [0];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = Buffer.byteLength(output);
    output += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(output);
  output += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) output += String(offsets[id]).padStart(10, '0') + ' 00000 n \n';
  output += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(output, 'binary');
}

export function registerRoadmapRoutes(app, { auth, asyncRoute, query, withTransaction, publicBase }) {
  // Client CRM: client rows are created/backfilled by an additive proposal trigger.
  app.get('/api/clients', auth, asyncRoute(async (req, res) => {
    const result = await query(`SELECT c.*,
      COUNT(DISTINCT p.id)::int AS proposal_count,
      COUNT(DISTINCT n.id)::int AS note_count,
      MAX(p.updated_at) AS last_proposal_activity
      FROM clients c
      LEFT JOIN proposals p ON p.client_id=c.id AND p.user_id=c.user_id
      LEFT JOIN client_notes n ON n.client_id=c.id AND n.user_id=c.user_id
      WHERE c.user_id=$1
      GROUP BY c.id ORDER BY c.updated_at DESC`, [req.user.sub]);
    res.json(result.rows);
  }));
  app.post('/api/clients', auth, asyncRoute(async (req, res) => {
    const name = asText(req.body?.name), email = asText(req.body?.email).toLowerCase();
    const company = asText(req.body?.company), phone = asText(req.body?.phone);
    if (name.length < 2 || name.length > 160 || email.length > 254 || company.length > 200 || phone.length > 50)
      return res.status(400).json({ error: 'Enter a valid client name and contact details.' });
    const key = email || name.toLowerCase();
    try {
      const result = await query(`INSERT INTO clients(user_id,name,email,company,phone,normalized_key)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING *`, [req.user.sub,name,email || null,company,phone,key]);
      res.status(201).json(result.rows[0]);
    } catch (error) {
      if (error.code === '23505') return res.status(409).json({ error: 'A client with this email or name already exists.' });
      throw error;
    }
  }));
  app.get('/api/clients/:id', auth, asyncRoute(async (req, res) => {
    const client = await query('SELECT * FROM clients WHERE id=$1 AND user_id=$2', [req.params.id,req.user.sub]);
    if (!client.rowCount) return res.status(404).json({ error: 'Client not found.' });
    const [proposals,notes,contacts] = await Promise.all([
      query('SELECT id,title,status,currency,line_items,updated_at FROM proposals WHERE client_id=$1 AND user_id=$2 ORDER BY updated_at DESC', [req.params.id,req.user.sub]),
      query('SELECT * FROM client_notes WHERE client_id=$1 AND user_id=$2 ORDER BY created_at DESC', [req.params.id,req.user.sub]),
      query('SELECT * FROM client_contacts WHERE client_id=$1 AND user_id=$2 ORDER BY contacted_at DESC', [req.params.id,req.user.sub])
    ]);
    res.json({ client:client.rows[0], proposals:proposals.rows, notes:notes.rows, contacts:contacts.rows });
  }));
  app.put('/api/clients/:id', auth, asyncRoute(async (req, res) => {
    const name=asText(req.body?.name), email=asText(req.body?.email).toLowerCase();
    const company=asText(req.body?.company), phone=asText(req.body?.phone);
    if(name.length<2||name.length>160||email.length>254||company.length>200||phone.length>50)
      return res.status(400).json({error:'Enter valid client details.'});
    try {
      const result=await query(`UPDATE clients SET name=$1,email=$2,company=$3,phone=$4,normalized_key=lower(btrim(COALESCE(NULLIF($2,''),$1))),updated_at=NOW()
        WHERE id=$5 AND user_id=$6 RETURNING *`,[name,email||null,company,phone,req.params.id,req.user.sub]);
      if(!result.rowCount)return res.status(404).json({error:'Client not found.'});
      res.json(result.rows[0]);
    } catch(error) {
      if(error.code==='23505')return res.status(409).json({error:'A client with this email or name already exists.'});
      throw error;
    }
  }));
  app.post('/api/clients/:id/notes', auth, asyncRoute(async (req,res)=>{
    const note=asText(req.body?.note);
    if(!note||note.length>10000)return res.status(400).json({error:'A note between 1 and 10,000 characters is required.'});
    const client=await query('SELECT id FROM clients WHERE id=$1 AND user_id=$2',[req.params.id,req.user.sub]);
    if(!client.rowCount)return res.status(404).json({error:'Client not found.'});
    const result=await query('INSERT INTO client_notes(user_id,client_id,note) VALUES($1,$2,$3) RETURNING *',[req.user.sub,req.params.id,note]);
    res.status(201).json(result.rows[0]);
  }));
  app.post('/api/clients/:id/contacts', auth, asyncRoute(async (req,res)=>{
    const type=asText(req.body?.contact_type)||'note', subject=asText(req.body?.subject), details=asText(req.body?.details);
    const proposalId=req.body?.proposal_id||null;
    if(!['call','email','meeting','message','note'].includes(type)||subject.length>200||details.length>5000)
      return res.status(400).json({error:'Check the contact type, subject and details.'});
    const client=await query('SELECT id FROM clients WHERE id=$1 AND user_id=$2',[req.params.id,req.user.sub]);
    if(!client.rowCount)return res.status(404).json({error:'Client not found.'});
    if(proposalId){const p=await query('SELECT id FROM proposals WHERE id=$1 AND user_id=$2 AND client_id=$3',[proposalId,req.user.sub,req.params.id]);if(!p.rowCount)return res.status(404).json({error:'Proposal not found for this client.'});}
    const result=await query(`INSERT INTO client_contacts(user_id,client_id,proposal_id,contact_type,subject,details)
      VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,[req.user.sub,req.params.id,proposalId,type,subject,details]);
    res.status(201).json(result.rows[0]);
  }));

  // Immutable proposal snapshots. Restoring a snapshot is itself a new draft edit.
  app.get('/api/proposals/:id/versions', auth, asyncRoute(async (req,res)=>{
    const owned=await query('SELECT id FROM proposals WHERE id=$1 AND user_id=$2',[req.params.id,req.user.sub]);
    if(!owned.rowCount)return res.status(404).json({error:'Proposal not found.'});
    const result=await query('SELECT id,version_number,actor,created_at FROM proposal_versions WHERE proposal_id=$1 AND user_id=$2 ORDER BY version_number DESC',[req.params.id,req.user.sub]);
    res.json(result.rows);
  }));
  app.get('/api/proposals/:id/versions/:versionId', auth, asyncRoute(async(req,res)=>{
    const result=await query('SELECT id,version_number,actor,created_at,snapshot FROM proposal_versions WHERE id=$1 AND proposal_id=$2 AND user_id=$3',[req.params.versionId,req.params.id,req.user.sub]);
    if(!result.rowCount)return res.status(404).json({error:'Proposal version not found.'});
    res.json(result.rows[0]);
  }));
  app.post('/api/proposals/:id/versions/:versionId/restore', auth, asyncRoute(async(req,res)=>{
    const version=await query('SELECT snapshot FROM proposal_versions WHERE id=$1 AND proposal_id=$2 AND user_id=$3',[req.params.versionId,req.params.id,req.user.sub]);
    if(!version.rowCount)return res.status(404).json({error:'Proposal version not found.'});
    const snapshot=version.rows[0].snapshot;
    const updated=await withTransaction(async client=>{
      await client.query("SELECT set_config('dealdesk.actor','human',true)");
      const result=await client.query(`UPDATE proposals SET title=$1,client_name=$2,client_email=$3,summary=$4,sections=$5,line_items=$6,currency=$7,valid_until=$8,terms=$9,updated_at=NOW()
        WHERE id=$10 AND user_id=$11 AND status='draft' RETURNING *`,[snapshot.title,snapshot.client_name,snapshot.client_email, snapshot.summary,JSON.stringify(snapshot.sections||[]),JSON.stringify(snapshot.line_items||[]),snapshot.currency,snapshot.valid_until||null,snapshot.terms||'',req.params.id,req.user.sub]);
      if(result.rowCount)await client.query('INSERT INTO proposal_events(proposal_id,type,detail) VALUES($1,$2,$3)',[req.params.id,'edited',JSON.stringify({source:'human',change:'version_restored',version_id:req.params.versionId})]);
      return result.rows[0];
    });
    if(!updated)return res.status(409).json({error:'Only draft proposals can be restored.'});
    res.json(updated);
  }));

  // Manual PDF export is read-only and renders the saved proposal and milestone data.
  app.get('/api/proposals/:id/pdf', auth, asyncRoute(async(req,res)=>{
    const proposal=await query('SELECT * FROM proposals WHERE id=$1 AND user_id=$2',[req.params.id,req.user.sub]);
    if(!proposal.rowCount)return res.status(404).json({error:'Proposal not found.'});
    const [milestones,payments]=await Promise.all([
      query('SELECT title,amount,currency,due_date,status FROM payment_milestones WHERE proposal_id=$1 AND user_id=$2 ORDER BY due_date NULLS LAST,created_at',[req.params.id,req.user.sub]),
      query('SELECT amount,currency,payment_date,status,payment_method FROM payments WHERE proposal_id=$1 AND user_id=$2 ORDER BY payment_date,created_at',[req.params.id,req.user.sub])
    ]);
    const pdf=proposalPdf(proposal.rows[0],milestones.rows,payments.rows);
    res.set({'Content-Type':'application/pdf','Content-Disposition':`attachment; filename="proposal-${req.params.id}.pdf"`,'Cache-Control':'no-store'});
    res.send(pdf);
  }));

  // Optional approval gate: it only applies after the owner explicitly requests approval.
  app.post('/api/proposals/:id/approvals', auth, asyncRoute(async(req,res)=>{
    const name=asText(req.body?.approver_name), email=asText(req.body?.approver_email).toLowerCase();
    const required=req.body?.required!==false;
    if(name.length<2||name.length>160||!/^\\S+@\\S+\\.\\S+$/.test(email)||email.length>254)
      return res.status(400).json({error:'Enter a valid approver name and email.'});
    const token=crypto.randomBytes(32).toString('hex');
    const outcome=await withTransaction(async client=>{
      const proposal=await client.query(`SELECT id,status,
        md5(jsonb_build_object('title',title,'client_name',client_name,'client_email',client_email,'summary',summary,
         'sections',sections,'line_items',line_items,'currency',currency,'valid_until',valid_until,'terms',terms)::text) AS revision_hash
        FROM proposals WHERE id=$1 AND user_id=$2 FOR UPDATE`,[req.params.id,req.user.sub]);
      if(!proposal.rowCount)return {kind:'not_found'};
      if(proposal.rows[0].status!=='draft')return {kind:'not_draft'};
      const result=await client.query(`INSERT INTO proposal_approvals(user_id,proposal_id,approver_name,approver_email,token_hash,required,revision_hash)
        VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,status,approver_name,approver_email,required,requested_at`,
        [req.user.sub,req.params.id,name,email,hashToken(token),required,proposal.rows[0].revision_hash]);
      return {kind:'created',approval:result.rows[0]};
    });
    if(outcome.kind==='not_found')return res.status(404).json({error:'Proposal not found.'});
    if(outcome.kind==='not_draft')return res.status(409).json({error:'Manager approval can only be requested for a draft proposal.'});
    res.status(201).json({...outcome.approval,approval_url:`${publicBase(req)}/approval/${token}`});
  }));
  app.get('/api/proposals/:id/approvals', auth, asyncRoute(async(req,res)=>{
    const proposal=await query('SELECT id FROM proposals WHERE id=$1 AND user_id=$2',[req.params.id,req.user.sub]);
    if(!proposal.rowCount)return res.status(404).json({error:'Proposal not found.'});
    const result=await query('SELECT id,approver_name,approver_email,status,required,comment,requested_at,responded_at FROM proposal_approvals WHERE proposal_id=$1 AND user_id=$2 ORDER BY requested_at DESC',[req.params.id,req.user.sub]);
    res.json(result.rows);
  }));
  app.get('/api/approval/:token', asyncRoute(async(req,res)=>{
    const result=await query(`SELECT a.id,a.approver_name,a.approver_email,a.status,a.comment,a.requested_at,p.title,p.client_name
      FROM proposal_approvals a JOIN proposals p ON p.id=a.proposal_id WHERE a.token_hash=$1`,[hashToken(req.params.token)]);
    if(!result.rowCount)return res.status(404).json({error:'Approval link is invalid.'});
    res.json(result.rows[0]);
  }));
  app.post('/api/approval/:token/respond', asyncRoute(async(req,res)=>{
    const action=req.body?.action, comment=asText(req.body?.comment);
    if(!['approved','rejected'].includes(action)||comment.length>2000)return res.status(400).json({error:'Choose approve or reject and keep the comment under 2,000 characters.'});
    const result=await query(`UPDATE proposal_approvals SET status=$1,comment=$2,responded_at=NOW()
      WHERE token_hash=$3 AND status='pending' RETURNING id,status,approver_name`,[action,comment,hashToken(req.params.token)]);
    if(!result.rowCount)return res.status(409).json({error:'This approval has already been answered or the link is invalid.'});
    res.json(result.rows[0]);
  }));

  // Client revision requests are separate from the existing accept/decline response.
  app.post('/api/public/:slug/revision-requests', asyncRoute(async(req,res)=>{
    const proposal=await query("SELECT id,user_id,client_id,status FROM proposals WHERE slug=$1 AND status='published'",[req.params.slug]);
    if(!proposal.rowCount)return res.status(404).json({error:'This published proposal is not available.'});
    const name=asText(req.body?.requester_name), email=asText(req.body?.requester_email).toLowerCase(), message=asText(req.body?.message);
    if(name.length<2||name.length>160||email.length>254||!message||message.length>5000)
      return res.status(400).json({error:'Enter your name and a revision request (up to 5,000 characters).'});
    const created=await withTransaction(async client=>{
      const r=await client.query(`INSERT INTO proposal_revision_requests(user_id,proposal_id,requester_name,requester_email,message)
        VALUES($1,$2,$3,$4,$5) RETURNING id,status,created_at`,[proposal.rows[0].user_id,proposal.rows[0].id,name,email,message]);
      if(proposal.rows[0].client_id) await client.query(`INSERT INTO client_contacts(user_id,client_id,proposal_id,contact_type,subject,details)
        VALUES($1,$2,$3,'message','Client revision request',$4)`,[proposal.rows[0].user_id,proposal.rows[0].client_id,proposal.rows[0].id,message]);
      return r.rows[0];
    });
    res.status(201).json({success:true,request:created});
  }));
  app.get('/api/proposals/:id/revision-requests', auth, asyncRoute(async(req,res)=>{
    const owned=await query('SELECT id FROM proposals WHERE id=$1 AND user_id=$2',[req.params.id,req.user.sub]);
    if(!owned.rowCount)return res.status(404).json({error:'Proposal not found.'});
    const result=await query('SELECT * FROM proposal_revision_requests WHERE proposal_id=$1 AND user_id=$2 ORDER BY created_at DESC',[req.params.id,req.user.sub]);
    res.json(result.rows);
  }));
  app.put('/api/revision-requests/:id', auth, asyncRoute(async(req,res)=>{
    const status=req.body?.status, responseNote=asText(req.body?.response_note);
    if(!['addressed','declined'].includes(status)||responseNote.length>5000)return res.status(400).json({error:'Choose addressed or declined and keep the response under 5,000 characters.'});
    const result=await query(`UPDATE proposal_revision_requests SET status=$1,response_note=$2,responded_at=NOW()
      WHERE id=$3 AND user_id=$4 AND status='pending' RETURNING *`,[status,responseNote,req.params.id,req.user.sub]);
    if(!result.rowCount)return res.status(404).json({error:'Pending revision request not found.'});
    res.json(result.rows[0]);
  }));


  // Manual payment records. These are bookkeeping entries only; no payment gateway is called.
  app.get('/api/payments', auth, asyncRoute(async(req,res)=>{
    const result=await query('SELECT pay.*,p.title AS proposal_title,p.client_name,m.title AS milestone_title FROM payments pay JOIN proposals p ON p.id=pay.proposal_id LEFT JOIN payment_milestones m ON m.id=pay.milestone_id WHERE pay.user_id=$1 ORDER BY pay.payment_date DESC,pay.created_at DESC',[req.user.sub]);
    res.json(result.rows);
  }));
  app.get('/api/proposals/:id/payments', auth, asyncRoute(async(req,res)=>{
    const owned=await query('SELECT id FROM proposals WHERE id=$1 AND user_id=$2',[req.params.id,req.user.sub]);
    if(!owned.rowCount)return res.status(404).json({error:'Proposal not found.'});
    const result=await query('SELECT * FROM payments WHERE proposal_id=$1 AND user_id=$2 ORDER BY payment_date DESC,created_at DESC',[req.params.id,req.user.sub]);
    res.json(result.rows);
  }));
  app.post('/api/proposals/:id/payments', auth, asyncRoute(async(req,res)=>{
    const owned=await query('SELECT id,currency FROM proposals WHERE id=$1 AND user_id=$2',[req.params.id,req.user.sub]);
    if(!owned.rowCount)return res.status(404).json({error:'Proposal not found.'});
    const amount=Number(req.body?.amount),currency=req.body?.currency||owned.rows[0].currency;
    const paymentDate=req.body?.payment_date||new Date().toISOString().slice(0,10);
    const method=asText(req.body?.payment_method),reference=asText(req.body?.reference),note=asText(req.body?.note),milestoneId=req.body?.milestone_id||null;
    if(!Number.isFinite(amount)||amount<0||!['USD','EUR','GBP','INR'].includes(currency)||!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)||method.length>80||reference.length>200||note.length>2000)
      return res.status(400).json({error:'Check payment amount, currency, date, method, reference and note.'});
    if(milestoneId){const m=await query('SELECT id FROM payment_milestones WHERE id=$1 AND proposal_id=$2 AND user_id=$3',[milestoneId,req.params.id,req.user.sub]);if(!m.rowCount)return res.status(404).json({error:'Payment milestone not found for this proposal.'});}
    const result=await query('INSERT INTO payments(user_id,proposal_id,milestone_id,amount,currency,payment_date,payment_method,reference,note) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *',[req.user.sub,req.params.id,milestoneId,amount,currency,paymentDate,method,reference,note]);
    res.status(201).json(result.rows[0]);
  }));
  app.put('/api/payments/:id', auth, asyncRoute(async(req,res)=>{
    const status=req.body?.status,note=asText(req.body?.note);
    if(!['recorded','refunded'].includes(status)||note.length>2000)return res.status(400).json({error:'Payment status must be recorded or refunded, with a note under 2,000 characters.'});
    const result=await query('UPDATE payments SET status=$1,note=$2,updated_at=NOW() WHERE id=$3 AND user_id=$4 RETURNING *',[status,note,req.params.id,req.user.sub]);
    if(!result.rowCount)return res.status(404).json({error:'Payment record not found.'});
    res.json(result.rows[0]);
  }));
  app.delete('/api/payments/:id', auth, asyncRoute(async(req,res)=>{
    const result=await query('DELETE FROM payments WHERE id=$1 AND user_id=$2 RETURNING id',[req.params.id,req.user.sub]);
    if(!result.rowCount)return res.status(404).json({error:'Payment record not found.'});
    res.status(204).end();
  }));

  // Payment tracking records status only; no payment collection or gateway is invoked.
  app.get('/api/proposals/:id/milestones', auth, asyncRoute(async(req,res)=>{
    const owned=await query('SELECT id FROM proposals WHERE id=$1 AND user_id=$2',[req.params.id,req.user.sub]);
    if(!owned.rowCount)return res.status(404).json({error:'Proposal not found.'});
    const result=await query('SELECT * FROM payment_milestones WHERE proposal_id=$1 AND user_id=$2 ORDER BY due_date NULLS LAST,created_at',[req.params.id,req.user.sub]);
    res.json(result.rows);
  }));
  app.post('/api/proposals/:id/milestones', auth, asyncRoute(async(req,res)=>{
    const owned=await query('SELECT id,currency FROM proposals WHERE id=$1 AND user_id=$2',[req.params.id,req.user.sub]);
    if(!owned.rowCount)return res.status(404).json({error:'Proposal not found.'});
    const title=asText(req.body?.title), amount=Number(req.body?.amount), currency=req.body?.currency||owned.rows[0].currency, dueDate=req.body?.due_date||null, note=asText(req.body?.note);
    if(!title||title.length>200||!Number.isFinite(amount)||amount<0||!['USD','EUR','GBP','INR'].includes(currency)||note.length>2000|| (dueDate&&!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)))
      return res.status(400).json({error:'Check milestone title, amount, currency, due date and note.'});
    const result=await query(`INSERT INTO payment_milestones(user_id,proposal_id,title,amount,currency,due_date,note)
      VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,[req.user.sub,req.params.id,title,amount,currency,dueDate,note]);
    res.status(201).json(result.rows[0]);
  }));
  app.put('/api/milestones/:id', auth, asyncRoute(async(req,res)=>{
    const status=req.body?.status;
    if(!['pending','paid','cancelled'].includes(status))return res.status(400).json({error:'Milestone status must be pending, paid or cancelled.'});
    const result=await query(`UPDATE payment_milestones SET status=$1,paid_at=CASE WHEN $1='paid' THEN COALESCE(paid_at,NOW()) ELSE NULL END,updated_at=NOW()
      WHERE id=$2 AND user_id=$3 RETURNING *`,[status,req.params.id,req.user.sub]);
    if(!result.rowCount)return res.status(404).json({error:'Milestone not found.'});
    res.json(result.rows[0]);
  }));
  app.delete('/api/milestones/:id', auth, asyncRoute(async(req,res)=>{
    const result=await query('DELETE FROM payment_milestones WHERE id=$1 AND user_id=$2 RETURNING id',[req.params.id,req.user.sub]);
    if(!result.rowCount)return res.status(404).json({error:'Milestone not found.'});
    res.status(204).end();
  }));
}
