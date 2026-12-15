import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import './workspace-sections.css';
import { filterAndSortProposals, proposalsToCsv } from './dashboard-utils.js';
import { createPollingGate } from './polling.js';
import { RoadmapWorkspace } from './roadmap-workspace.jsx';

const API = '/api';
const money = (amount, currency = 'USD') => new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 2 }).format(Number(amount || 0));
const dateLabel = value => value ? new Date(value).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
const total = p => Number(p.total ?? (p.line_items || []).reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.unit_price || 0), 0));
async function get(url) {
  const token = localStorage.getItem('dealdesk_token');
  const response = await fetch(API + url, { cache: 'no-store', headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache', ...(token ? { Authorization: 'Bearer ' + token } : {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Could not load this section.');
  return data;
}
async function put(url, body) {
  const token = localStorage.getItem('dealdesk_token');
  const response = await fetch(API + url, { method: 'PUT', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache', Pragma: 'no-cache', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Could not save this change.');
  return data;
}
function useProposals() {
  const [proposals, setProposals] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [updatedAt, setUpdatedAt] = useState(null);
  const pollGate = useRef(createPollingGate());
  const refresh = async (showLoading = false) => pollGate.current.run(async(isActive) => {
    if (showLoading) setLoading(true);
    try {
      const rows = await get('/proposals');
      if(isActive()){setProposals(rows); setError(''); setUpdatedAt(new Date());}
    } catch (err) { if(isActive())setError(err.message); }
    finally { if(isActive())setLoading(false); }
  });
  useEffect(() => {
    pollGate.current.start();
    refresh(true);
    const timer = setInterval(() => refresh(false), 8000);
    return () => { pollGate.current.stop(); clearInterval(timer); };
  }, []);
  return { proposals, loading, error, updatedAt, refresh };
}
function PageHeader({ eyebrow, title, description, action }) {
  return <header className="workspace-page-header"><div><span className="eyebrow">{eyebrow}</span><h1>{title}</h1><p>{description}</p></div>{action}</header>;
}
function Notice({ error }) { return error ? <div className="alert" role="alert">{error}</div> : null; }
function Loading() { return <div className="workspace-loading"><span className="spinner"/> Loading your results…</div>; }
function Empty({ title, detail, action }) { return <div className="workspace-empty"><span>◇</span><h3>{title}</h3><p>{detail}</p>{action}</div>; }
function ProposalTable({ rows, emptyTitle = 'No proposals yet', emptyText = 'Create a proposal or ask Claude to draft one.' }) {
  if (!rows.length) return <Empty title={emptyTitle} detail={emptyText} action={<Link className="btn btn-primary" to="/proposals/new">＋ New proposal</Link>} />;
  return <div className="workspace-table-wrap"><table className="workspace-table"><thead><tr><th>PROPOSAL</th><th>CLIENT</th><th>STATUS</th><th>VALUE</th><th>VIEWS</th><th/></tr></thead><tbody>{rows.map(p => <tr key={p.id}><td><Link className="workspace-proposal-title" to={'/proposals/' + p.id}>{p.title}</Link><small>Updated {dateLabel(p.updated_at)}</small></td><td>{p.client_name}<small>{p.client_email || 'No email saved'}</small></td><td><span className={'status status-' + p.status}>{p.status}</span></td><td className="workspace-money">{money(total(p), p.currency)}</td><td>{p.view_count || 0}</td><td><Link className="workspace-open" to={'/proposals/' + p.id}>Open →</Link></td></tr>)}</tbody></table></div>;
}
function ProposalsSection() {
  const { proposals, loading, error, updatedAt, refresh } = useProposals();
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [sort, setSort] = useState('updated');
  const rows = useMemo(() => filterAndSortProposals(proposals, { query, status, sort }), [proposals, query, status, sort]);
  function exportCsv() {
    const blob = new Blob([proposalsToCsv(rows)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob); const anchor = document.createElement('a');
    anchor.href = url; anchor.download = 'dealdesk-proposals.csv'; anchor.click(); URL.revokeObjectURL(url);
  }
  const filters = ['all', 'draft', 'published', 'accepted', 'declined'];
  return <>
    <PageHeader eyebrow="WORK MANAGEMENT" title="Proposals" description="Review every draft, published proposal and client decision in one place." action={<Link className="btn btn-primary" to="/proposals/new">＋ New proposal</Link>} />
    <Notice error={error}/>
    <div className="workspace-metric-row"><div><strong>{proposals.length}</strong><span>Total proposals</span></div><div><strong>{proposals.filter(p=>p.status==='draft').length}</strong><span>Drafts</span></div><div><strong>{proposals.filter(p=>p.status==='published').length}</strong><span>Awaiting response</span></div><div><strong>{proposals.filter(p=>p.status==='accepted').length}</strong><span>Accepted</span></div></div>
    <section className="workspace-panel"><div className="workspace-toolbar"><input aria-label="Search proposals" placeholder="Search proposal or client…" value={query} onChange={e=>setQuery(e.target.value)}/><div className="workspace-toolbar-actions"><label className="workspace-sort">Sort<select value={sort} onChange={e=>setSort(e.target.value)}><option value="updated">Recently updated</option><option value="total">Highest value</option><option value="views">Most viewed</option><option value="title">Title A–Z</option></select></label><button className="btn btn-outline" onClick={exportCsv} disabled={!rows.length}>Export CSV</button><button className="btn btn-outline" onClick={()=>refresh(true)} disabled={loading}>↻ Refresh</button></div></div><div className="workspace-filters">{filters.map(f=><button key={f} className={status===f?'selected':''} onClick={()=>setStatus(f)}>{f==='all'?'All':f[0].toUpperCase()+f.slice(1)} <span>{f==='all'?proposals.length:proposals.filter(p=>p.status===f).length}</span></button>)}</div>{loading?<Loading/>:<ProposalTable rows={rows} emptyTitle={proposals.length?'No matching proposals':'No proposals created yet'} emptyText={proposals.length?'Try another search or status filter.':'Your proposals will appear here after you create one or connect Claude.'}/>}<div className="workspace-footnote">{updatedAt?'Last synced ' + updatedAt.toLocaleTimeString(): 'Waiting for first sync'} · Refreshes every 8 seconds</div></section>
  </>;
}
function TemplatesSection() {
  const empty = { name:'', description:'', title:'', summary:'', sections:[{heading:'',body:''}], line_items:[{description:'',quantity:1,unit_price:0}], currency:'INR', terms:'' };
  const [templates,setTemplates]=useState([]);
  const [form,setForm]=useState(empty);
  const [editing,setEditing]=useState(null);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  async function refresh(){setLoading(true);try{setTemplates(await get('/templates'));setError('');}catch(e){setError(e.message);}finally{setLoading(false);}}
  useEffect(()=>{refresh();},[]);
  const update=(key,value)=>setForm(current=>({...current,[key]:value}));
  const updateSection=(i,key,value)=>update('sections',form.sections.map((s,n)=>n===i?{...s,[key]:value}:s));
  const updateItem=(i,key,value)=>update('line_items',form.line_items.map((item,n)=>n===i?{...item,[key]:['quantity','unit_price'].includes(key)?Number(value):value}:item));
  function startEdit(template){setEditing(template.id);setForm({name:template.name,description:template.description||'',title:template.title||'',summary:template.summary||'',sections:template.sections||[],line_items:template.line_items||[],currency:template.currency||'INR',terms:template.terms||''});setNotice('');}
  function reset(){setEditing(null);setForm(empty);setError('');setNotice('');}
  async function save(e){e.preventDefault();setBusy(true);setError('');setNotice('');try{const token=localStorage.getItem('dealdesk_token');const response=await fetch(API+(editing?'/templates/'+editing:'/templates'),{method:editing?'PUT':'POST',cache:'no-store',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(form)});const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'Could not save template.');await refresh();reset();setNotice(editing?'Template updated.':'Template created.');}catch(e){setError(e.message);}finally{setBusy(false);}}
  async function remove(id){if(!window.confirm('Delete this template? Existing proposals created from it will not be affected.'))return;try{const token=localStorage.getItem('dealdesk_token');const response=await fetch(API+'/templates/'+id,{method:'DELETE',headers:token?{Authorization:'Bearer '+token}:{}});if(!response.ok){const data=await response.json().catch(()=>({}));throw new Error(data.error||'Could not delete template.');}await refresh();if(editing===id)reset();}catch(e){setError(e.message);}}
  return <>
    <PageHeader eyebrow="REUSABLE CONTENT" title="Proposal templates" description="Create reusable proposal starting points for recurring services. Templates never publish proposals." action={<Link className="btn btn-primary" to="/proposals/new">＋ New proposal</Link>}/>
    <Notice error={error}/>{notice&&<div className="success-note" role="status">{notice}</div>}
    <div className="templates-layout">
      <section className="workspace-panel">
        <div className="workspace-panel-heading"><div><span className="eyebrow">YOUR LIBRARY</span><h2>Saved templates</h2></div><span className="workspace-count">{templates.length}</span></div>
        {loading?<Loading/>:templates.length===0?<Empty title="Start with a reusable template" detail="Save a standard service scope, pricing structure and terms to speed up future proposals."/>:<div className="template-list">{templates.map(t=><article className="template-card" key={t.id}><div className="template-card-head"><span className="template-icon">▧</span><div><h3>{t.name}</h3><p>{t.description||'No description added'}</p></div></div><div className="template-meta"><span>{(t.sections||[]).length} scope sections</span><span>{(t.line_items||[]).length} price items</span><span>{t.currency}</span></div><div className="template-actions"><Link className="btn btn-primary" to={'/proposals/new?template='+t.id}>Use template →</Link><button className="btn btn-outline" onClick={()=>startEdit(t)}>Edit</button><button className="btn btn-ghost" onClick={()=>remove(t.id)}>Delete</button></div></article>)}</div>}
      </section>
      <section className="workspace-panel template-form-panel"><div className="workspace-panel-heading"><div><span className="eyebrow">{editing?'EDIT TEMPLATE':'TEMPLATE BUILDER'}</span><h2>{editing?'Update template':'Create a template'}</h2></div>{editing&&<button className="btn btn-ghost" onClick={reset}>Cancel</button>}</div>
        <form className="template-form" onSubmit={save}>
          <label>Template name<input required maxLength="120" value={form.name} onChange={e=>update('name',e.target.value)} placeholder="e.g. Website design package"/></label>
          <label>Description<input maxLength="500" value={form.description} onChange={e=>update('description',e.target.value)} placeholder="When should this template be used?"/></label>
          <label>Default proposal title<input maxLength="200" value={form.title} onChange={e=>update('title',e.target.value)} placeholder="e.g. Website redesign proposal"/></label>
          <label>Summary<textarea rows="3" maxLength="10000" value={form.summary} onChange={e=>update('summary',e.target.value)}/></label>
          <div className="template-subheading"><b>Scope sections</b><button type="button" className="btn btn-small btn-outline" onClick={()=>update('sections',[...form.sections,{heading:'',body:''}])}>＋ Add section</button></div>
          {form.sections.map((s,i)=><div className="template-repeater" key={i}><input aria-label="Section heading" required value={s.heading} onChange={e=>updateSection(i,'heading',e.target.value)} placeholder="Section heading"/><textarea aria-label="Section details" required rows="2" value={s.body} onChange={e=>updateSection(i,'body',e.target.value)} placeholder="Describe the work and deliverables"/><button type="button" className="text-danger" onClick={()=>update('sections',form.sections.filter((_,n)=>n!==i))}>Remove section</button></div>)}
          <div className="template-subheading"><b>Pricing structure</b><button type="button" className="btn btn-small btn-outline" onClick={()=>update('line_items',[...form.line_items,{description:'',quantity:1,unit_price:0}])}>＋ Add item</button></div>
          {form.line_items.map((item,i)=><div className="template-price-row" key={i}><input required aria-label="Price item description" value={item.description} onChange={e=>updateItem(i,'description',e.target.value)} placeholder="Description"/><input required aria-label="Quantity" type="number" min="0.01" step="any" value={item.quantity} onChange={e=>updateItem(i,'quantity',e.target.value)}/><input required aria-label="Unit price" type="number" min="0" step="0.01" value={item.unit_price} onChange={e=>updateItem(i,'unit_price',e.target.value)}/><button type="button" className="text-danger" onClick={()=>update('line_items',form.line_items.filter((_,n)=>n!==i))}>×</button></div>)}
          <label>Currency<select value={form.currency} onChange={e=>update('currency',e.target.value)}>{['INR','USD','EUR','GBP'].map(c=><option key={c}>{c}</option>)}</select></label>
          <label>Terms and conditions<textarea rows="3" maxLength="10000" value={form.terms} onChange={e=>update('terms',e.target.value)} placeholder="Payment schedule, revisions, exclusions…"/></label>
          <div className="template-form-actions"><button className="btn btn-primary" disabled={busy}>{busy?'Saving…':editing?'Update template':'Save template'}</button><button type="button" className="btn btn-outline" onClick={reset}>Clear</button></div>
        </form>
      </section>
    </div>
  </>;
}
function ClientsSection() {
  const { proposals, loading, error, updatedAt } = useProposals();
  const [query,setQuery] = useState('');
  const clients = useMemo(() => {
    const map = new Map();
    proposals.forEach(p => {
      const key = (p.client_email || p.client_name).toLowerCase();
      const client = map.get(key) || { name:p.client_name, email:p.client_email, proposals:[], currencies:{} };
      client.proposals.push(p);
      client.currencies[p.currency] = (client.currencies[p.currency] || 0) + total(p);
      map.set(key, client);
    });
    return [...map.values()].sort((a,b)=>b.proposals.length-a.proposals.length);
  }, [proposals]);
  const visibleClients = clients.filter(c => [c.name,c.email].filter(Boolean).join(' ').toLowerCase().includes(query.toLowerCase()));
  return <>
    <PageHeader eyebrow="RELATIONSHIPS" title="Clients" description="A client directory built from your proposal history, with each relationship's work and value." action={<Link className="btn btn-primary" to="/proposals/new">＋ New proposal</Link>}/>
    <Notice error={error}/>
    <div className="workspace-metric-row"><div><strong>{clients.length}</strong><span>Unique clients</span></div><div><strong>{proposals.length}</strong><span>Proposals created</span></div><div><strong>{proposals.filter(p=>p.status==='accepted').length}</strong><span>Accepted work</span></div></div>
    {loading?<Loading/>:clients.length===0?<Empty title="Your client directory is ready" detail="Create a proposal and its client will automatically appear here." action={<Link className="btn btn-primary" to="/proposals/new">＋ Create first proposal</Link>}/>:<><div className="workspace-toolbar client-search"><input aria-label="Search clients" placeholder="Search client name or email…" value={query} onChange={e=>setQuery(e.target.value)}/><span>{visibleClients.length} of {clients.length} clients</span></div>{visibleClients.length===0?<Empty title="No matching clients" detail="Try a different name or email address."/>:<div className="client-directory">{visibleClients.map(c=><article className="client-record" key={c.email||c.name}><div className="client-record-head"><span className="client-record-avatar">{(c.name||'C').slice(0,1).toUpperCase()}</span><div><h2>{c.name}</h2><p>{c.email||'No email saved'}</p></div><span className="client-record-count">{c.proposals.length} proposal{c.proposals.length===1?'':'s'}</span></div><div className="client-record-stats"><div><small>Accepted</small><b>{c.proposals.filter(p=>p.status==='accepted').length}</b></div><div><small>Awaiting response</small><b>{c.proposals.filter(p=>p.status==='published').length}</b></div><div><small>Drafts</small><b>{c.proposals.filter(p=>p.status==='draft').length}</b></div><div><small>Latest activity</small><b>{dateLabel(c.proposals.map(p=>p.updated_at).sort().at(-1))}</b></div></div><div className="client-record-work"><b>Proposal history</b>{c.proposals.sort((a,b)=>new Date(b.updated_at)-new Date(a.updated_at)).map(p=><Link to={'/proposals/'+p.id} key={p.id}><span>{p.title}<small>{dateLabel(p.updated_at)}</small></span><span className={'status status-'+p.status}>{p.status}</span><strong>{money(total(p),p.currency)}</strong></Link>)}</div></article>)}</div>}</>}
    <div className="workspace-footnote">{updatedAt?'Client records synced ' + updatedAt.toLocaleTimeString():''} · Based on saved proposals; no separate client records are invented.</div>
  </>;
}
function localDateTime(value) {
  if (!value) return '';
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function FollowupCard({ proposal, onSaved }) {
  const [when, setWhen] = useState(localDateTime(proposal.follow_up_at));
  const [note, setNote] = useState(proposal.follow_up_note || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setWhen(localDateTime(proposal.follow_up_at)); setNote(proposal.follow_up_note || ''); }, [proposal.follow_up_at, proposal.follow_up_note]);
  async function save(clear = false) {
    setBusy(true); setError('');
    try {
      await put('/proposals/' + proposal.id + '/follow-up', {
        follow_up_at: clear || !when ? null : new Date(when).toISOString(),
        follow_up_note: clear ? '' : note
      });
      await onSaved();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  const due = proposal.follow_up_at && new Date(proposal.follow_up_at) <= new Date();
  return <article className="followup-record followup-managed-card">
    <div className="followup-record-icon">↗</div>
    <div className="followup-record-main"><h3>{proposal.client_name}</h3><p>{proposal.title}</p><small>{proposal.view_count || 0} client views · Published {dateLabel(proposal.published_at)}</small>
      <div className="followup-form">
        <label>Follow-up date and time<input type="datetime-local" value={when} onChange={e=>setWhen(e.target.value)}/></label>
        <label>Note<input maxLength="1000" value={note} onChange={e=>setNote(e.target.value)} placeholder="e.g. Check whether the client has questions"/></label>
        <div className="followup-form-actions"><button className="btn btn-primary" onClick={()=>save(false)} disabled={busy || !when}>{busy?'Saving…':'Save follow-up'}</button><button type="button" className="btn btn-outline" disabled={busy || !proposal.follow_up_at} onClick={()=>save(true)}>Clear</button></div>
        {error&&<small className="followup-error" role="alert">{error}</small>}
      </div>
    </div>
    <div className="followup-record-value"><strong>{money(total(proposal),proposal.currency)}</strong><span className={due?'followup-due':'followup-date'}>{proposal.follow_up_at ? (due?'Due now · ':'Scheduled · ')+new Date(proposal.follow_up_at).toLocaleString() : 'No follow-up scheduled'}</span></div>
    <Link className="btn btn-outline" to={'/proposals/'+proposal.id}>Open →</Link>
  </article>;
}
function FollowUpsSection() {
  const { proposals, loading, error, updatedAt, refresh } = useProposals();
  const published = proposals.filter(p=>p.status==='published').sort((a,b)=>{
    if(!a.follow_up_at&&!b.follow_up_at)return new Date(a.updated_at)-new Date(b.updated_at);
    if(!a.follow_up_at)return 1;if(!b.follow_up_at)return -1;
    return new Date(a.follow_up_at)-new Date(b.follow_up_at);
  });
  const due = published.filter(p=>p.follow_up_at&&new Date(p.follow_up_at)<=new Date()).length;
  const scheduled = published.filter(p=>p.follow_up_at).length;
  const responded = proposals.filter(p=>['accepted','declined'].includes(p.status)).sort((a,b)=>new Date(b.updated_at)-new Date(a.updated_at));
  return <>
    <PageHeader eyebrow="CLIENT NEXT STEPS" title="Follow-ups" description="Schedule and manage human-led follow-ups for proposals that are waiting on a client." action={<button className="btn btn-outline" onClick={()=>refresh(true)} disabled={loading}>↻ Refresh</button>}/>
    <Notice error={error}/>
    <div className="workspace-metric-row"><div><strong>{published.length}</strong><span>Awaiting response</span></div><div><strong>{scheduled}</strong><span>Scheduled follow-ups</span></div><div><strong>{due}</strong><span>Due follow-ups</span></div><div><strong>{responded.length}</strong><span>Responses received</span></div></div>
    <section className="workspace-panel"><div className="workspace-panel-heading"><div><span className="eyebrow">FOLLOW-UP QUEUE</span><h2>Published proposals</h2></div><span className="workspace-count">{published.length}</span></div>
      {loading?<Loading/>:published.length===0?<Empty title="No follow-ups are needed yet" detail="When you publish a proposal, it will appear here so you can schedule a reminder and keep the client conversation moving."/>:<div className="followup-records">{published.map(p=><FollowupCard key={p.id} proposal={p} onSaved={()=>refresh(false)}/>)}</div>}
    </section>
    <section className="workspace-panel"><div className="workspace-panel-heading"><div><span className="eyebrow">RECENT DECISIONS</span><h2>Client responses</h2></div></div>{responded.length?<ProposalTable rows={responded}/>:<Empty title="No client responses yet" detail="Accepted and declined proposals will be listed here."/>}</section>
    <div className="workspace-footnote">{updatedAt?'Last synced ' + updatedAt.toLocaleTimeString():''} · Follow-up dates are saved to the database and this queue refreshes every 8 seconds.</div>
  </>;
}
function ActivitySection() {
  const [events,setEvents] = useState([]);
  const [notifications,setNotifications] = useState([]);
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState('');
  const [updatedAt,setUpdatedAt] = useState(null);
  const pollGate=useRef(createPollingGate());
  async function refresh(showLoading=false) {
    return pollGate.current.run(async(isActive)=>{
      if(showLoading)setLoading(true);
      try {
        const [activityRows,notificationRows] = await Promise.all([get('/activity?limit=100'),get('/notifications')]);
        if(isActive()){setEvents(activityRows);setNotifications(notificationRows);setError('');setUpdatedAt(new Date());}
      } catch(err) { if(isActive())setError(err.message); }
      finally { if(isActive())setLoading(false); }
    });
  }
  useEffect(()=>{pollGate.current.start();refresh(true);const timer=setInterval(()=>refresh(false),8000);return()=>{pollGate.current.stop();clearInterval(timer);};},[]);
  const labels = {created:'Proposal created',edited:'Proposal updated',published:'Published to client',unpublished:'Unpublished',viewed:'Client viewed proposal',accepted:'Client accepted',declined:'Client declined'};
  return <>
    <PageHeader eyebrow="WORKSPACE UPDATES" title="Activity & notifications" description="A live record of Claude drafts, human changes, client engagement and follow-up actions." action={<button className="btn btn-outline" onClick={()=>refresh(true)} disabled={loading}>↻ Refresh</button>}/>
    <Notice error={error}/>
    <div className="workspace-metric-row"><div><strong>{notifications.length}</strong><span>Actionable notifications</span></div><div><strong>{events.length}</strong><span>Recent activity events</span></div><div><strong>{notifications.filter(n=>n.type==='follow_up_due').length}</strong><span>Follow-ups due</span></div></div>
    {loading?<Loading/>:<>
      <section className="workspace-panel"><div className="workspace-panel-heading"><div><span className="eyebrow">NEEDS ATTENTION</span><h2>Actionable notifications</h2></div><span className="workspace-count">{notifications.length}</span></div>
        {notifications.length===0?<Empty title="You're all caught up" detail="New Claude drafts, due follow-ups and recent client decisions will appear here."/>:<div className="notification-list">{notifications.map((n,i)=><Link className="notification-row" to={'/proposals/'+n.proposal_id} key={n.type+'-'+n.proposal_id+'-'+i}><span className={'notification-icon notification-'+n.type}>{n.type==='claude_draft'?'✳':n.type==='follow_up_due'?'◷':'✓'}</span><span><b>{n.title}</b><small>{n.client_name} · {n.message}</small></span><time>{dateLabel(n.happened_at)}</time><strong>Open →</strong></Link>)}</div>}
      </section>
      <section className="workspace-panel"><div className="workspace-panel-heading"><div><span className="eyebrow">THE PAPER TRAIL</span><h2>Recent activity</h2></div><span className="workspace-count">{events.length}</span></div>
        {events.length===0?<Empty title="No activity yet" detail="Proposal creation, edits, publishing and client responses will be recorded here."/>:<div className="workspace-activity-list">{events.map(event=><article className="workspace-activity-row" key={event.id}><span className={'activity-dot dot-'+event.type}/><div><b>{labels[event.type]||event.type.replaceAll('_',' ')}</b><p><Link to={'/proposals/'+event.proposal_id}>{event.title}</Link> · {event.client_name}</p>{event.detail?.source&&<small>{event.detail.source==='claude'?'Created or updated through Claude MCP':'Recorded in DealDesk'}{event.detail?.change==='follow_up_scheduled'?' · Follow-up scheduled':event.detail?.change==='follow_up_cleared'?' · Follow-up cleared':''}</small>}</div><time>{new Date(event.created_at).toLocaleString()}</time></article>)}</div>}
      </section>
    </>}
    <div className="workspace-footnote">{updatedAt?'Last synced '+updatedAt.toLocaleTimeString():''} · Updates refresh every 8 seconds from saved proposal and event records.</div>
  </>;
}
function InsightsSection() {
  const { proposals, loading, error, updatedAt, refresh } = useProposals();
  const count = status => proposals.filter(p=>p.status===status).length;
  const currencies = useMemo(()=>proposals.reduce((acc,p)=>{acc[p.currency]=(acc[p.currency]||0)+total(p);return acc;},{}),[proposals]);
  const max = Math.max(1,...['draft','published','accepted','declined'].map(count));
  const views = proposals.reduce((n,p)=>n+Number(p.view_count||0),0);
  const decided = count('accepted')+count('declined');
  const conversion = decided ? Math.round(count('accepted')/decided*100) : 0;
  const statusRows = [['Drafts','draft','#d3a04d'],['Published','published','#557fe0'],['Accepted','accepted','#249574'],['Declined','declined','#d97870']];
  return <>
    <PageHeader eyebrow="BUSINESS PERFORMANCE" title="Insights" description="A clear view of proposal volume, client engagement and outcomes from your saved records." action={<button className="btn btn-outline" onClick={()=>refresh(true)} disabled={loading}>↻ Refresh</button>}/>
    <Notice error={error}/>
    {loading?<Loading/>:<>
      <div className="workspace-metric-row"><div><strong>{proposals.length}</strong><span>Total proposals</span></div><div><strong>{views}</strong><span>Recorded client views</span></div><div><strong>{conversion}%</strong><span>Acceptance of decisions</span></div><div><strong>{decided}</strong><span>Client decisions</span></div></div>
      <div className="insights-page-grid"><section className="workspace-panel"><div className="workspace-panel-heading"><div><span className="eyebrow">PIPELINE BREAKDOWN</span><h2>Proposal status</h2></div></div><div className="insight-bars">{statusRows.map(([label,key,color])=><div className="insight-bar-row" key={key}><div><span>{label}</span><b>{count(key)}</b></div><div className="insight-bar-track"><span style={{width:(count(key)/max*100)+'%',background:color}}/></div></div>)}</div></section><section className="workspace-panel"><div className="workspace-panel-heading"><div><span className="eyebrow">PORTFOLIO VALUE</span><h2>Value by currency</h2></div></div>{Object.keys(currencies).length?<div className="currency-breakdown">{Object.entries(currencies).map(([currency,value])=><div key={currency}><span>{currency}</span><strong>{money(value,currency)}</strong></div>)}</div>:<Empty title="No portfolio value yet" detail="Proposal totals will be summarized here by currency."/ >}</section></div>
      <section className="workspace-panel"><div className="workspace-panel-heading"><div><span className="eyebrow">TOP OF MIND</span><h2>Most viewed proposals</h2></div></div><ProposalTable rows={[...proposals].sort((a,b)=>Number(b.view_count||0)-Number(a.view_count||0)).slice(0,5)}/></section>
    </>}
    <div className="workspace-footnote">{updatedAt?'Metrics refreshed ' + updatedAt.toLocaleTimeString():''} · Values are grouped by currency and calculated from proposal line items.</div>
  </>;
}
function ClaudeSection() {
  const [me,setMe] = useState(null);
  const [error,setError] = useState('');
  const [copied,setCopied] = useState(false);
  useEffect(()=>{get('/me').then(setMe).catch(e=>setError(e.message));},[]);
  async function copy(){try{await navigator.clipboard.writeText(me.mcp_url);setCopied(true);setTimeout(()=>setCopied(false),1800);}catch{setError('Copy failed. Select the URL and copy it manually.');}}
  return <>
    <PageHeader eyebrow="INTEGRATIONS" title="Claude MCP" description="Connect Claude to your DealDesk workspace so it can create and update proposal drafts."/>
    <Notice error={error}/>
    <section className="workspace-panel mcp-section-card"><div className="workspace-panel-heading"><div><span className="eyebrow">PRIVATE CONNECTOR</span><h2>Your MCP connection URL</h2></div><span className="workspace-ready"><i/> Ready</span></div><div className="workspace-mcp-url"><code>{me?.mcp_url||'Loading your private connector URL…'}</code><button className="btn btn-primary" disabled={!me} onClick={copy}>{copied?'Copied ✓':'Copy URL'}</button></div><p className="workspace-security">Treat this URL like a password. Anyone who has it can access the workspace's MCP tools. Do not share it publicly.</p></section>
    <section className="workspace-panel"><div className="workspace-panel-heading"><div><span className="eyebrow">SETUP GUIDE</span><h2>Connect in four steps</h2></div></div><ol className="mcp-steps"><li>Open Claude and go to <b>Settings → Connectors</b>.</li><li>Choose <b>Add custom connector</b>.</li><li>Name it <b>DealDesk</b> and paste the private URL above.</li><li>Open a new Claude chat, enable DealDesk, and ask it to create a proposal draft.</li></ol></section>
    <section className="workspace-panel"><div className="workspace-panel-heading"><div><span className="eyebrow">AVAILABLE WORKFLOW</span><h2>What Claude can do</h2></div></div><div className="mcp-tool-grid"><article><b>Create proposal</b><p>Create a proposal as a draft for human review.</p></article><article><b>Update proposal</b><p>Revise an existing draft. Published proposals cannot be edited by MCP.</p></article><article><b>List proposals</b><p>Find proposals and check their current status.</p></article><article><b>Get proposal</b><p>Read proposal details and its latest activity.</p></article><article><b>Proposal templates</b><p>Create, list, read, update and delete reusable templates.</p></article><article><b>Version history</b><p>List and read immutable snapshots from draft edits.</p></article><article><b>Client history</b><p>Read CRM profiles, proposal relationships, notes and contacts.</p></article><article><b>Payments</b><p>Record received payments and manage payment milestones without collecting money.</p></article><article><b>Follow-ups</b><p>List and schedule reminders on published proposals; no client messages are sent.</p></article></div><p className="workspace-security">Publishing remains a human-only action in DealDesk. Claude does not publish proposals, and no AI model runs inside this application.</p></section>
  </>;
}
export default function WorkspaceSection({ type, session }) {
  return <div className="workspace-section-page">
    {type==='proposals'&&<ProposalsSection/>}
    {type==='templates'&&<TemplatesSection/>}
    {type==='clients'&&<RoadmapWorkspace type="clients"/>}
    {type==='payments'&&<RoadmapWorkspace type="payments"/>}
    {type==='follow-ups'&&<FollowUpsSection/>}
    {type==='activity'&&<ActivitySection/>}
    {type==='insights'&&<InsightsSection/>}
    {type==='claude'&&<ClaudeSection/>}
  </div>;
}
