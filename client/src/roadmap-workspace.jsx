import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import './roadmap-workspace.css';

async function api(path, options = {}) {
  const token = localStorage.getItem('dealdesk_token');
  const response = await fetch('/api' + path, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(options.headers || {})
    }
  });
  if (response.status === 204) return null;
  const data = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null;
  if (!response.ok) throw new Error(data?.error || 'The request could not be completed.');
  return data;
}
const money = (value, currency='INR') => new Intl.NumberFormat(undefined,{style:'currency',currency,maximumFractionDigits:2}).format(Number(value||0));
const date = value => value ? new Date(value).toLocaleString() : '—';

export function RoadmapWorkspace({type}) {
  const [clients,setClients]=useState([]);
  const [proposals,setProposals]=useState([]);
  const [selected,setSelected]=useState(null);
  const [profile,setProfile]=useState(null);
  const [milestones,setMilestones]=useState([]);
  const [payments,setPayments]=useState([]);
  const [form,setForm]=useState({name:'',email:'',company:'',phone:''});
  const [profileForm,setProfileForm]=useState({name:'',email:'',company:'',phone:''});
  const [note,setNote]=useState('');
  const [contact,setContact]=useState({contact_type:'call',subject:'',details:''});
  const [payment,setPayment]=useState({proposal_id:'',title:'',amount:'',currency:'INR',due_date:'',note:''});
  const [paymentRecord,setPaymentRecord]=useState({proposal_id:'',amount:'',currency:'INR',payment_date:new Date().toISOString().slice(0,10),payment_method:'',reference:'',note:''});
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  async function loadClients(){const rows=await api('/clients');setClients(rows);}
  async function openClient(id){setSelected(id);const data=await api('/clients/'+id);setProfile(data);setProfileForm({name:data.client.name||'',email:data.client.email||'',company:data.client.company||'',phone:data.client.phone||''});}
  async function loadPayments(){
    const [rows,records]=await Promise.all([api('/proposals'),api('/payments')]);setProposals(rows);setPayments(records);
    const all=await Promise.all(rows.map(async p=>({proposal:p,items:await api('/proposals/'+p.id+'/milestones')})));
    setMilestones(all.flatMap(x=>x.items.map(item=>({...item,proposal_title:x.proposal.title,client_name:x.proposal.client_name}))));
  }
  useEffect(()=>{(type==='clients'?loadClients():loadPayments()).catch(e=>setError(e.message));},[type]);
  async function run(work){setBusy(true);setError('');try{await work();}catch(e){setError(e.message);}finally{setBusy(false);}}
  async function createClient(e){e.preventDefault();await run(async()=>{const created=await api('/clients',{method:'POST',body:JSON.stringify(form)});setForm({name:'',email:'',company:'',phone:''});await loadClients();await openClient(created.id);});}
  async function saveProfile(e){e.preventDefault();await run(async()=>{await api('/clients/'+selected,{method:'PUT',body:JSON.stringify(profileForm)});await loadClients();await openClient(selected);});}
  async function addNote(e){e.preventDefault();await run(async()=>{await api('/clients/'+selected+'/notes',{method:'POST',body:JSON.stringify({note})});setNote('');await openClient(selected);});}
  async function addContact(e){e.preventDefault();await run(async()=>{await api('/clients/'+selected+'/contacts',{method:'POST',body:JSON.stringify(contact)});setContact({contact_type:'call',subject:'',details:''});await openClient(selected);});}
  async function addPayment(e){e.preventDefault();await run(async()=>{await api('/proposals/'+payment.proposal_id+'/milestones',{method:'POST',body:JSON.stringify({...payment,amount:Number(payment.amount),due_date:payment.due_date||null})});setPayment({...payment,title:'',amount:'',due_date:'',note:''});await loadPayments();});}
  async function addPaymentRecord(e){e.preventDefault();await run(async()=>{await api('/proposals/'+paymentRecord.proposal_id+'/payments',{method:'POST',body:JSON.stringify({...paymentRecord,amount:Number(paymentRecord.amount)})});setPaymentRecord({...paymentRecord,amount:'',reference:'',note:''});await loadPayments();});}
  if(type==='clients')return <div className="workspace-section-page">
    <header className="workspace-page-header"><div><span className="eyebrow">RELATIONSHIPS</span><h1>Client CRM</h1><p>Client profiles, proposal relationships, notes and contact history.</p></div></header>
    {error&&<div className="alert" role="alert">{error}</div>}
    <section className="workspace-panel"><h2>Add a client</h2><form className="roadmap-inline-form" onSubmit={createClient}>
      <label>Name<input required minLength="2" value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label>
      <label>Email<input type="email" value={form.email} onChange={e=>setForm({...form,email:e.target.value})}/></label>
      <label>Company<input value={form.company} onChange={e=>setForm({...form,company:e.target.value})}/></label>
      <label>Phone<input value={form.phone} onChange={e=>setForm({...form,phone:e.target.value})}/></label>
      <button className="btn btn-primary" disabled={busy}>Add client</button>
    </form></section>
    <div className="roadmap-two-col"><section className="workspace-panel"><h2>Client directory</h2>{clients.length===0?<p>No client profiles yet. Existing proposal clients will appear here automatically.</p>:clients.map(c=><button type="button" className={'roadmap-client-row '+(selected===c.id?'selected':'')} key={c.id} onClick={()=>openClient(c.id)}><b>{c.name}</b><small>{c.email||'No email'} · {c.proposal_count} proposals · {c.note_count} notes</small></button>)}</section>
    <section className="workspace-panel"><h2>Client profile</h2>{!profile?<p>Select a client to view its profile and history.</p>:<>
      <h3>{profile.client.name}</h3><form onSubmit={saveProfile} className="roadmap-stack"><label>Name<input required value={profileForm.name} onChange={e=>setProfileForm({...profileForm,name:e.target.value})}/></label><label>Email<input type="email" value={profileForm.email} onChange={e=>setProfileForm({...profileForm,email:e.target.value})}/></label><label>Company<input value={profileForm.company} onChange={e=>setProfileForm({...profileForm,company:e.target.value})}/></label><label>Phone<input value={profileForm.phone} onChange={e=>setProfileForm({...profileForm,phone:e.target.value})}/></label><button className="btn btn-outline" disabled={busy}>Update profile</button></form>
      <h3>Proposal history</h3>{profile.proposals.map(p=><p key={p.id}><Link to={'/proposals/'+p.id}>{p.title}</Link> · {p.status}</p>)}
      <h3>Notes</h3>{profile.notes.map(n=><p className="roadmap-note" key={n.id}>{n.note}<small>{date(n.created_at)}</small></p>)}
      <form onSubmit={addNote}><label>Add note<textarea required maxLength="10000" value={note} onChange={e=>setNote(e.target.value)}/></label><button className="btn btn-primary" disabled={busy}>Save note</button></form>
      <h3>Contact history</h3>{profile.contacts.map(c=><p className="roadmap-note" key={c.id}><b>{c.contact_type}: {c.subject}</b><br/>{c.details}<small>{date(c.contacted_at)}</small></p>)}
      <form onSubmit={addContact} className="roadmap-stack"><label>Contact type<select value={contact.contact_type} onChange={e=>setContact({...contact,contact_type:e.target.value})}><option>call</option><option>email</option><option>meeting</option><option>message</option><option>note</option></select></label><label>Subject<input value={contact.subject} onChange={e=>setContact({...contact,subject:e.target.value})}/></label><label>Details<textarea value={contact.details} onChange={e=>setContact({...contact,details:e.target.value})}/></label><button className="btn btn-outline" disabled={busy}>Log contact</button></form>
    </>}</section></div>
  </div>;
  return <div className="workspace-section-page">
    <header className="workspace-page-header"><div><span className="eyebrow">FINANCE OPERATIONS</span><h1>Payment tracking</h1><p>Record expected payments and milestone status. DealDesk does not collect payments.</p></div></header>
    {error&&<div className="alert" role="alert">{error}</div>}
    <section className="workspace-panel"><h2>Add a payment milestone</h2><form className="roadmap-inline-form" onSubmit={addPayment}>
      <label>Proposal<select required value={payment.proposal_id} onChange={e=>{const p=proposals.find(x=>x.id===e.target.value);setPayment({...payment,proposal_id:e.target.value,currency:p?.currency||'INR'});}}><option value="">Select proposal</option>{proposals.map(p=><option key={p.id} value={p.id}>{p.title} — {p.client_name}</option>)}</select></label>
      <label>Milestone<input required value={payment.title} onChange={e=>setPayment({...payment,title:e.target.value})}/></label>
      <label>Amount<input required type="number" min="0" step="0.01" value={payment.amount} onChange={e=>setPayment({...payment,amount:e.target.value})}/></label>
      <label>Due date<input type="date" value={payment.due_date} onChange={e=>setPayment({...payment,due_date:e.target.value})}/></label>
      <label>Note<input value={payment.note} onChange={e=>setPayment({...payment,note:e.target.value})}/></label>
      <button className="btn btn-primary" disabled={busy||!payment.proposal_id}>Save milestone</button>
    </form></section>
    
    <section className="workspace-panel"><h2>Record a received payment</h2><p>Record money received outside DealDesk. This form does not charge clients or connect to a payment gateway.</p><form className="roadmap-inline-form" onSubmit={addPaymentRecord}>
      <label>Proposal<select required value={paymentRecord.proposal_id} onChange={e=>{const p=proposals.find(x=>x.id===e.target.value);setPaymentRecord({...paymentRecord,proposal_id:e.target.value,currency:p?.currency||'INR'});}}><option value="">Select proposal</option>{proposals.map(p=><option key={p.id} value={p.id}>{p.title} — {p.client_name}</option>)}</select></label>
      <label>Amount<input required type="number" min="0" step="0.01" value={paymentRecord.amount} onChange={e=>setPaymentRecord({...paymentRecord,amount:e.target.value})}/></label>
      <label>Payment date<input type="date" required value={paymentRecord.payment_date} onChange={e=>setPaymentRecord({...paymentRecord,payment_date:e.target.value})}/></label>
      <label>Method<input value={paymentRecord.payment_method} onChange={e=>setPaymentRecord({...paymentRecord,payment_method:e.target.value})} placeholder="Bank transfer, cash…"/></label>
      <label>Reference<input value={paymentRecord.reference} onChange={e=>setPaymentRecord({...paymentRecord,reference:e.target.value})}/></label>
      <label>Note<input value={paymentRecord.note} onChange={e=>setPaymentRecord({...paymentRecord,note:e.target.value})}/></label>
      <button className="btn btn-primary" disabled={busy||!paymentRecord.proposal_id}>Record payment</button>
    </form></section>
    <section className="workspace-panel"><h2>Recorded payments</h2>{payments.length===0?<p>No payments recorded yet.</p>:payments.map(p=><article className="roadmap-payment-row" key={p.id}><div><b>{p.proposal_title}</b><small>{p.client_name} · {p.payment_date} · {p.payment_method||'Method not set'} {p.reference?'· '+p.reference:''}</small></div><strong>{money(p.amount,p.currency)}</strong><span className={'status '+(p.status==='recorded'?'status-accepted':'status-declined')}>{p.status}</span><select aria-label={'Update payment '+p.id+' status'} value={p.status} onChange={e=>run(async()=>{await api('/payments/'+p.id,{method:'PUT',body:JSON.stringify({status:e.target.value,note:p.note||''})});await loadPayments();})}><option value="recorded">Recorded</option><option value="refunded">Refunded</option></select><button className="btn btn-ghost" onClick={()=>run(async()=>{await api('/payments/'+p.id,{method:'DELETE'});await loadPayments();})}>Delete</button></article>)}</section>
<section className="workspace-panel"><h2>Recorded milestones</h2>{milestones.length===0?<p>No payment milestones recorded yet.</p>:milestones.map(m=><article className="roadmap-payment-row" key={m.id}><div><b>{m.title}</b><small>{m.proposal_title} · {m.client_name} · Due {m.due_date||'not set'}</small></div><strong>{money(m.amount,m.currency)}</strong><span className={'status status-'+(m.status==='paid'?'accepted':m.status==='cancelled'?'declined':'draft')}>{m.status}</span><select aria-label={'Update '+m.title+' status'} value={m.status} onChange={e=>run(async()=>{await api('/milestones/'+m.id,{method:'PUT',body:JSON.stringify({status:e.target.value})});await loadPayments();})}><option value="pending">Pending</option><option value="paid">Paid</option><option value="cancelled">Cancelled</option></select><button className="btn btn-ghost" onClick={()=>run(async()=>{await api('/milestones/'+m.id,{method:'DELETE'});await loadPayments();})}>Delete</button></article>)}</section>
  </div>;
}

export function RoadmapProposalPanel({proposalId,status}) {
  const [versions,setVersions]=useState([]),[milestones,setMilestones]=useState([]),[approvals,setApprovals]=useState([]),[revisions,setRevisions]=useState([]);
  const [approval,setApproval]=useState({approver_name:'',approver_email:''}),[approvalUrl,setApprovalUrl]=useState('');
  const [milestone,setMilestone]=useState({title:'',amount:'',due_date:''});
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  async function load(){const [v,m,a,r]=await Promise.all([api('/proposals/'+proposalId+'/versions'),api('/proposals/'+proposalId+'/milestones'),api('/proposals/'+proposalId+'/approvals'),api('/proposals/'+proposalId+'/revision-requests')]);setVersions(v);setMilestones(m);setApprovals(a);setRevisions(r);}
  useEffect(()=>{if(proposalId)load().catch(e=>setError(e.message));},[proposalId]);
  async function run(work){setBusy(true);setError('');try{await work();}catch(e){setError(e.message);}finally{setBusy(false);}}
  async function downloadPdf(){const token=localStorage.getItem('dealdesk_token');const response=await fetch('/api/proposals/'+proposalId+'/pdf',{headers:{Authorization:'Bearer '+token}});if(!response.ok)throw new Error('PDF export failed.');const blob=await response.blob();const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='proposal-'+proposalId+'.pdf';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  async function createApproval(e){e.preventDefault();await run(async()=>{const result=await api('/proposals/'+proposalId+'/approvals',{method:'POST',body:JSON.stringify({...approval,required:true})});setApprovalUrl(result.approval_url);try{await navigator.clipboard.writeText(result.approval_url);}catch{}setApproval({approver_name:'',approver_email:''});await load();});}
  async function createMilestone(e){e.preventDefault();await run(async()=>{await api('/proposals/'+proposalId+'/milestones',{method:'POST',body:JSON.stringify({...milestone,amount:Number(milestone.amount),due_date:milestone.due_date||null})});setMilestone({title:'',amount:'',due_date:''});await load();});}
  if(!proposalId)return null;
  return <section className="side-card roadmap-tools"><span className="eyebrow">ROADMAP TOOLS</span><h3>Export and history</h3>
    {error&&<p className="roadmap-error" role="alert">{error}</p>}
    <button className="btn btn-outline" onClick={()=>run(downloadPdf)} disabled={busy}>Download proposal PDF</button>
    <h4>Version history</h4>{versions.length?versions.map(v=><div className="roadmap-history-row" key={v.id}><span>Version {v.version_number}<small>{date(v.created_at)} · {v.actor}</small></span><button className="btn btn-ghost" onClick={()=>run(async()=>{const snap=await api('/proposals/'+proposalId+'/versions/'+v.id);window.alert(JSON.stringify(snap.snapshot,null,2));})}>View</button>{status==='draft'&&<button className="btn btn-ghost" onClick={()=>run(async()=>{if(window.confirm('Restore this snapshot? The current draft will be saved as a new version.')){await api('/proposals/'+proposalId+'/versions/'+v.id+'/restore',{method:'POST'});window.location.reload();}})}>Restore</button>}</div>):<p>No draft versions have been captured yet. The first snapshot is created when you save an edit.</p>}
    <h4>Payment milestones</h4>{milestones.map(m=><p key={m.id}>{m.title} · {money(m.amount,m.currency)} · {m.status}</p>)}<form onSubmit={createMilestone} className="roadmap-stack"><label>Milestone<input required value={milestone.title} onChange={e=>setMilestone({...milestone,title:e.target.value})}/></label><label>Amount<input required type="number" min="0" step="0.01" value={milestone.amount} onChange={e=>setMilestone({...milestone,amount:e.target.value})}/></label><label>Due date<input type="date" value={milestone.due_date} onChange={e=>setMilestone({...milestone,due_date:e.target.value})}/></label><button className="btn btn-outline" disabled={busy}>Add milestone</button></form>
    <h4>Manager approval</h4>{approvals.map(a=><p key={a.id}>{a.approver_name} · {a.status} {a.required?'· required':''}</p>)}{approvalUrl&&<p className="roadmap-note">Approval link: <a href={approvalUrl} target="_blank" rel="noreferrer">Open review link</a></p>}<form onSubmit={createApproval} className="roadmap-stack"><label>Approver name<input required value={approval.approver_name} onChange={e=>setApproval({...approval,approver_name:e.target.value})}/></label><label>Approver email<input required type="email" value={approval.approver_email} onChange={e=>setApproval({...approval,approver_email:e.target.value})}/></label><button className="btn btn-outline" disabled={busy}>Request approval and copy link</button></form>
    <h4>Client revision requests</h4>{revisions.length?revisions.map(r=><article className="roadmap-note" key={r.id}><b>{r.requester_name} · {r.status}</b><p>{r.message}</p>{r.status==='pending'&&<div className="roadmap-actions"><button className="btn btn-outline" onClick={()=>run(async()=>{await api('/revision-requests/'+r.id,{method:'PUT',body:JSON.stringify({status:'addressed',response_note:'We will review and address this request.'})});await load();})}>Mark addressed</button><button className="btn btn-ghost" onClick={()=>run(async()=>{await api('/revision-requests/'+r.id,{method:'PUT',body:JSON.stringify({status:'declined',response_note:'This request cannot be accommodated as submitted.'})});await load();})}>Decline request</button></div>}</article>):<p>No revision requests yet.</p>}
  </section>;
}

export function ApprovalPage() {
  const {token}=useParams();
  const [data,setData]=useState(null),[comment,setComment]=useState(''),[error,setError]=useState(''),[done,setDone]=useState(false),[busy,setBusy]=useState(false);
  useEffect(()=>{api('/approval/'+token).then(setData).catch(e=>setError(e.message));},[token]);
  async function respond(action){setBusy(true);setError('');try{await api('/approval/'+token+'/respond',{method:'POST',body:JSON.stringify({action,comment})});setDone(true);}catch(e){setError(e.message);}finally{setBusy(false);}}
  return <main className="public-page"><article className="proposal-document"><span className="eyebrow">DEALDESK MANAGER REVIEW</span>{error&&<div className="alert">{error}</div>}{data&&<><h1>{data.title}</h1><p>Approval requested from {data.approver_name} ({data.approver_email}).</p>{done||data.status!=='pending'?<p>This approval is {done?'recorded':data.status}.</p>:<><label>Comment<textarea value={comment} onChange={e=>setComment(e.target.value)} maxLength="2000"/></label><div className="response-actions"><button className="btn btn-primary" disabled={busy} onClick={()=>respond('approved')}>Approve</button><button className="btn btn-outline" disabled={busy} onClick={()=>respond('rejected')}>Reject</button></div></>}</>}</article></main>;
}

export function RevisionRequestForm({slug,published}) {
  const [form,setForm]=useState({requester_name:'',requester_email:'',message:''}),[notice,setNotice]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  if(!published)return null;
  async function submit(e){e.preventDefault();setBusy(true);setError('');setNotice('');try{await api('/public/'+slug+'/revision-requests',{method:'POST',body:JSON.stringify(form)});setNotice('Your revision request has been sent to the proposal owner.');setForm({requester_name:'',requester_email:'',message:''});}catch(err){setError(err.message);}finally{setBusy(false);}}
  return <section className="client-response roadmap-revision-form"><span className="eyebrow">REQUEST A CHANGE</span><h2>Need a revision?</h2><p>Send a separate revision request without accepting or declining the proposal.</p><form onSubmit={submit}><label>Your name<input required value={form.requester_name} onChange={e=>setForm({...form,requester_name:e.target.value})}/></label><label>Email<input type="email" value={form.requester_email} onChange={e=>setForm({...form,requester_email:e.target.value})}/></label><label>What would you like changed?<textarea required maxLength="5000" value={form.message} onChange={e=>setForm({...form,message:e.target.value})}/></label><button className="btn btn-outline" disabled={busy}>Send revision request</button></form>{error&&<p className="roadmap-error">{error}</p>}{notice&&<p role="status">{notice}</p>}</section>;
}
