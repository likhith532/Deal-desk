import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

const databaseUrl = process.env.TEST_DATABASE_URL;

test('roadmap modules preserve proposal workflow and enforce workspace boundaries', { skip: !databaseUrl }, async () => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = databaseUrl;
  process.env.JWT_SECRET = 'roadmap-integration-secret-at-least-32-characters';
  process.env.BASE_URL = 'http://127.0.0.1';
  process.env.SEED_DEMO = 'false';

  const [{ app }, db] = await Promise.all([import('../src/index.js'), import('../src/db.js')]);
  const { initDb, query, pool } = db;
  await initDb();
  const suffix = crypto.randomUUID();
  const passwordHash = await bcrypt.hash('roadmap-integration-password', 4);
  const user = (await query('INSERT INTO users(name,email,password_hash,mcp_token) VALUES($1,$2,$3,$4) RETURNING id',
    ['Roadmap Owner', 'roadmap-' + suffix + '@example.test', passwordHash, crypto.randomBytes(32).toString('hex')])).rows[0];
  const other = (await query('INSERT INTO users(name,email,password_hash,mcp_token) VALUES($1,$2,$3,$4) RETURNING id',
    ['Other Owner', 'roadmap-other-' + suffix + '@example.test', passwordHash, crypto.randomBytes(32).toString('hex')])).rows[0];
  const token = jwt.sign({sub:user.id},process.env.JWT_SECRET,{expiresIn:'1h'});
  const otherToken = jwt.sign({sub:other.id},process.env.JWT_SECRET,{expiresIn:'1h'});
  const server = app.listen(0);
  await new Promise(resolve=>server.once('listening',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  async function api(path,options={}) {
    const response=await fetch(origin+path,{...options,headers:{
      ...(options.body?{'Content-Type':'application/json'}:{}),
      ...(options.token?{Authorization:'Bearer '+options.token}:{})
    }});
    const type=response.headers.get('content-type')||'';
    const data=response.status===204?null:type.includes('application/json')?await response.json():Buffer.from(await response.arrayBuffer());
    return {response,data};
  }

  try {
    const proposalPayload={title:'Original Draft',client_name:'Roadmap Client',client_email:'client-'+suffix+'@example.test',summary:'Original summary',
      sections:[{heading:'Scope',body:'Original work'}],line_items:[{description:'Design',quantity:1,unit_price:1000}],currency:'INR',terms:'Original terms'};
    const created=await api('/api/proposals',{method:'POST',token,body:JSON.stringify(proposalPayload)});
    assert.equal(created.response.status,201);
    const proposalId=created.data.id;
    const slug=created.data.slug;

    const edited=await api('/api/proposals/'+proposalId,{method:'PUT',token,body:JSON.stringify({...proposalPayload,title:'Edited Draft',summary:'Updated summary'})});
    assert.equal(edited.response.status,200);
    const versions=await api('/api/proposals/'+proposalId+'/versions',{token});
    assert.equal(versions.response.status,200);
    assert.equal(versions.data.length,1,'the pre-edit draft must be preserved as an immutable snapshot');
    const version=await api('/api/proposals/'+proposalId+'/versions/'+versions.data[0].id,{token});
    assert.equal(version.data.snapshot.title,'Original Draft');
    const restored=await api('/api/proposals/'+proposalId+'/versions/'+versions.data[0].id+'/restore',{method:'POST',token,body:'{}'});
    assert.equal(restored.response.status,200);
    assert.equal(restored.data.title,'Original Draft');
    const afterRestore=await api('/api/proposals/'+proposalId+'/versions',{token});
    assert.equal(afterRestore.data.length,2,'restoring must preserve the old snapshot and record the replaced draft as another version');
    assert.equal((await api('/api/proposals/'+proposalId+'/versions/'+versions.data[0].id,{token})).data.snapshot.title,'Original Draft');
    const activityAfterRestore=await api('/api/activity?limit=100',{token});
    assert.ok(activityAfterRestore.data.some(event=>event.detail?.change==='version_restored'));

    const clients=await api('/api/clients',{token});
    assert.equal(clients.response.status,200);
    const client=clients.data.find(x=>x.email===proposalPayload.client_email);
    assert.ok(client,'existing proposal client should be backfilled into CRM');
    const note=await api('/api/clients/'+client.id+'/notes',{method:'POST',token,body:JSON.stringify({note:'Discussed launch schedule.'})});
    assert.equal(note.response.status,201);
    const contact=await api('/api/clients/'+client.id+'/contacts',{method:'POST',token,body:JSON.stringify({contact_type:'call',subject:'Kickoff call',details:'Discussed requirements.',proposal_id:proposalId})});
    assert.equal(contact.response.status,201);
    const profile=await api('/api/clients/'+client.id,{token});
    assert.equal(profile.data.notes.length,1);
    assert.equal(profile.data.contacts.length,1);
    assert.equal(profile.data.proposals.length,1);

    const milestone=await api('/api/proposals/'+proposalId+'/milestones',{method:'POST',token,body:JSON.stringify({title:'Advance payment',amount:500,currency:'INR'})});
    assert.equal(milestone.response.status,201);
    const paid=await api('/api/milestones/'+milestone.data.id,{method:'PUT',token,body:JSON.stringify({status:'paid'})});
    assert.equal(paid.data.status,'paid');
    assert.ok(paid.data.paid_at,'marking paid records a timestamp but does not collect money');
    const payment=await api('/api/proposals/'+proposalId+'/payments',{method:'POST',token,body:JSON.stringify({amount:250,currency:'INR',payment_method:'Bank transfer',reference:'BANK-TEST-01',milestone_id:milestone.data.id})});
    assert.equal(payment.response.status,201);
    assert.equal(payment.data.status,'recorded');
    const paymentList=await api('/api/payments',{token});
    assert.ok(paymentList.data.some(x=>x.id===payment.data.id));
    const refunded=await api('/api/payments/'+payment.data.id,{method:'PUT',token,body:JSON.stringify({status:'refunded',note:'Test refund record'})});
    assert.equal(refunded.data.status,'refunded');

    const pdf=await api('/api/proposals/'+proposalId+'/pdf',{token});
    assert.equal(pdf.response.status,200);
    assert.match(pdf.response.headers.get('content-type'),/application\/pdf/);
    assert.equal(pdf.data.subarray(0,8).toString(),'%PDF-1.4');
    assert.ok(pdf.data.toString('binary').includes('250.00'),'PDF export includes manually recorded payment data');

    const approval=await api('/api/proposals/'+proposalId+'/approvals',{method:'POST',token,body:JSON.stringify({approver_name:'Manager Reviewer',approver_email:'manager@example.test',required:true})});
    assert.equal(approval.response.status,201);
    const blockedPublish=await api('/api/proposals/'+proposalId+'/publish',{method:'POST',token,body:'{}'});
    assert.equal(blockedPublish.response.status,409,'a required pending approval blocks publishing');
    const approvalToken=new URL(approval.data.approval_url).pathname.split('/').at(-1);
    const approved=await api('/api/approval/'+approvalToken+'/respond',{method:'POST',body:JSON.stringify({action:'approved',comment:'Approved for publication.'})});
    assert.equal(approved.response.status,200);

    // An edit changes the proposal revision and invalidates prior approvals.
    const editedAfterApproval=await api('/api/proposals/'+proposalId,{method:'PUT',token,body:JSON.stringify({...proposalPayload,summary:'Changed after manager approval'})});
    assert.equal(editedAfterApproval.response.status,200);
    const staleApprovalPublish=await api('/api/proposals/'+proposalId+'/publish',{method:'POST',token,body:'{}'});
    assert.equal(staleApprovalPublish.response.status,409,'approval for an older proposal revision cannot authorize the edited version');

    // Every required approver for the same revision must approve; a newer approval cannot bypass an older pending one.
    const approverA=await api('/api/proposals/'+proposalId+'/approvals',{method:'POST',token,body:JSON.stringify({approver_name:'Approver A',approver_email:'approver-a@example.test',required:true})});
    const approverB=await api('/api/proposals/'+proposalId+'/approvals',{method:'POST',token,body:JSON.stringify({approver_name:'Approver B',approver_email:'approver-b@example.test',required:true})});
    assert.equal(approverA.response.status,201);
    assert.equal(approverB.response.status,201);
    const tokenA=new URL(approverA.data.approval_url).pathname.split('/').at(-1);
    const tokenB=new URL(approverB.data.approval_url).pathname.split('/').at(-1);
    const approvedB=await api('/api/approval/'+tokenB+'/respond',{method:'POST',body:JSON.stringify({action:'approved',comment:'Approved.'})});
    assert.equal(approvedB.response.status,200);
    const pendingAStillBlocks=await api('/api/proposals/'+proposalId+'/publish',{method:'POST',token,body:'{}'});
    assert.equal(pendingAStillBlocks.response.status,409,'a newer approval cannot bypass an older required pending approval');
    const rejectedA=await api('/api/approval/'+tokenA+'/respond',{method:'POST',body:JSON.stringify({action:'rejected',comment:'Needs changes.'})});
    assert.equal(rejectedA.response.status,200);
    const approverC=await api('/api/proposals/'+proposalId+'/approvals',{method:'POST',token,body:JSON.stringify({approver_name:'Approver C',approver_email:'approver-c@example.test',required:true})});
    assert.equal(approverC.response.status,201);
    const tokenC=new URL(approverC.data.approval_url).pathname.split('/').at(-1);
    const approvedC=await api('/api/approval/'+tokenC+'/respond',{method:'POST',body:JSON.stringify({action:'approved',comment:'Approved.'})});
    assert.equal(approvedC.response.status,200);
    const rejectedStillBlocks=await api('/api/proposals/'+proposalId+'/publish',{method:'POST',token,body:'{}'});
    assert.equal(rejectedStillBlocks.response.status,409,'a newer approved record cannot bypass an older required rejection');

    // A further content edit creates a new revision; fresh approvals for that exact version permit publishing.
    const finalEdit=await api('/api/proposals/'+proposalId,{method:'PUT',token,body:JSON.stringify({...proposalPayload,summary:'Final approved version'})});
    assert.equal(finalEdit.response.status,200);
    const finalApproval=await api('/api/proposals/'+proposalId+'/approvals',{method:'POST',token,body:JSON.stringify({approver_name:'Final Manager',approver_email:'final-manager@example.test',required:true})});
    assert.equal(finalApproval.response.status,201);
    const finalToken=new URL(finalApproval.data.approval_url).pathname.split('/').at(-1);
    const finalApproved=await api('/api/approval/'+finalToken+'/respond',{method:'POST',body:JSON.stringify({action:'approved',comment:'Approved for publication.'})});
    assert.equal(finalApproved.response.status,200);
    const published=await api('/api/proposals/'+proposalId+'/publish',{method:'POST',token,body:'{}'});
    assert.equal(published.response.status,200,'the existing human publish action works after every required approval for the current version');

    const revision=await api('/api/public/'+slug+'/revision-requests',{method:'POST',body:JSON.stringify({requester_name:'Client Reviewer',requester_email:'client@example.test',message:'Please adjust the delivery timeline.'})});
    assert.equal(revision.response.status,201);
    const revisions=await api('/api/proposals/'+proposalId+'/revision-requests',{token});
    assert.equal(revisions.response.status,200);
    assert.equal(revisions.data.length,1);
    const addressed=await api('/api/revision-requests/'+revisions.data[0].id,{method:'PUT',token,body:JSON.stringify({status:'addressed',response_note:'Timeline will be reviewed.'})});
    assert.equal(addressed.data.status,'addressed');

    assert.equal((await api('/api/proposals/'+proposalId+'/versions',{token:otherToken})).response.status,404);
    assert.equal((await api('/api/clients/'+client.id,{token:otherToken})).response.status,404);
    assert.equal((await api('/api/proposals/'+proposalId+'/milestones',{token:otherToken})).response.status,404);
    assert.equal((await api('/api/proposals/'+proposalId+'/payments',{token:otherToken})).response.status,404);
    assert.equal((await api('/api/payments',{token:otherToken})).data.length,0);
  } finally {
    await new Promise(resolve=>server.close(resolve));
    await query('DELETE FROM users WHERE id = ANY($1::uuid[])',[[user.id,other.id]]);
    await pool.end();
  }
});
