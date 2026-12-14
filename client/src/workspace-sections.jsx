import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import './workspace-sections.css';

const API = '/api';
const money = (amount, currency = 'USD') => new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 2 }).format(Number(amount || 0));
const dateLabel = value => value ? new Date(value).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
const total = p => Number(p.total ?? (p.line_items || []).reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.unit_price || 0), 0));
async function get(url) {
  const response = await fetch(API + url);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Could not load this section.');
  return data;
}
function useProposals() {
  const [proposals, setProposals] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [updatedAt, setUpdatedAt] = useState(null);
  const refresh = async (showLoading = false) => {
    if (showLoading) setLoading(true);
    try {
      const rows = await get('/proposals');
      setProposals(rows);
      setError('');
      setUpdatedAt(new Date());
    } catch (err) { setError(err.message); }
    finally { setLoading(false); }
  };
  useEffect(() => {
    refresh(true);
    const timer = setInterval(() => refresh(false), 8000);
    return () => clearInterval(timer);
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
  const rows = useMemo(() => proposals.filter(p => (status === 'all' || p.status === status) && [p.title, p.client_name, p.client_email].join(' ').toLowerCase().includes(query.toLowerCase())).sort((a,b) => new Date(b.updated_at) - new Date(a.updated_at)), [proposals, query, status]);
  const filters = ['all', 'draft', 'published', 'accepted', 'declined'];
  return <>
    <PageHeader eyebrow="WORK MANAGEMENT" title="Proposals" description="Review every draft, published proposal and client decision in one place." action={<Link className="btn btn-primary" to="/proposals/new">＋ New proposal</Link>} />
    <Notice error={error}/>
    <div className="workspace-metric-row"><div><strong>{proposals.length}</strong><span>Total proposals</span></div><div><strong>{proposals.filter(p=>p.status==='draft').length}</strong><span>Drafts</span></div><div><strong>{proposals.filter(p=>p.status==='published').length}</strong><span>Awaiting response</span></div><div><strong>{proposals.filter(p=>p.status==='accepted').length}</strong><span>Accepted</span></div></div>
    <section className="workspace-panel"><div className="workspace-toolbar"><input aria-label="Search proposals" placeholder="Search proposal or client…" value={query} onChange={e=>setQuery(e.target.value)}/><button className="btn btn-outline" onClick={()=>refresh(true)} disabled={loading}>↻ Refresh</button></div><div className="workspace-filters">{filters.map(f=><button key={f} className={status===f?'selected':''} onClick={()=>setStatus(f)}>{f==='all'?'All':f[0].toUpperCase()+f.slice(1)} <span>{f==='all'?proposals.length:proposals.filter(p=>p.status===f).length}</span></button>)}</div>{loading?<Loading/>:<ProposalTable rows={rows} emptyTitle={proposals.length?'No matching proposals':'No proposals created yet'} emptyText={proposals.length?'Try another search or status filter.':'Your proposals will appear here after you create one or connect Claude.'}/>}<div className="workspace-footnote">{updatedAt?'Last synced ' + updatedAt.toLocaleTimeString(): 'Waiting for first sync'} · Refreshes every 8 seconds</div></section>
  </>;
}
function ClientsSection() {
  const { proposals, loading, error, updatedAt } = useProposals();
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
  return <>
    <PageHeader eyebrow="RELATIONSHIPS" title="Clients" description="A client directory built from your proposal history, with each relationship's work and value." action={<Link className="btn btn-primary" to="/proposals/new">＋ New proposal</Link>}/>
    <Notice error={error}/>
    <div className="workspace-metric-row"><div><strong>{clients.length}</strong><span>Unique clients</span></div><div><strong>{proposals.length}</strong><span>Proposals created</span></div><div><strong>{proposals.filter(p=>p.status==='accepted').length}</strong><span>Accepted work</span></div></div>
    {loading?<Loading/>:clients.length===0?<Empty title="Your client directory is ready" detail="Create a proposal and its client will automatically appear here." action={<Link className="btn btn-primary" to="/proposals/new">＋ Create first proposal</Link>}/>:<div className="client-directory">{clients.map(c=><article className="client-record" key={c.email||c.name}><div className="client-record-head"><span className="client-record-avatar">{(c.name||'C').slice(0,1).toUpperCase()}</span><div><h2>{c.name}</h2><p>{c.email||'No email saved'}</p></div><span className="client-record-count">{c.proposals.length} proposal{c.proposals.length===1?'':'s'}</span></div><div className="client-record-stats"><div><small>Accepted</small><b>{c.proposals.filter(p=>p.status==='accepted').length}</b></div><div><small>Awaiting response</small><b>{c.proposals.filter(p=>p.status==='published').length}</b></div><div><small>Drafts</small><b>{c.proposals.filter(p=>p.status==='draft').length}</b></div><div><small>Latest activity</small><b>{dateLabel(c.proposals.map(p=>p.updated_at).sort().at(-1))}</b></div></div><div className="client-record-work"><b>Proposal history</b>{c.proposals.sort((a,b)=>new Date(b.updated_at)-new Date(a.updated_at)).map(p=><Link to={'/proposals/'+p.id} key={p.id}><span>{p.title}<small>{dateLabel(p.updated_at)}</small></span><span className={'status status-'+p.status}>{p.status}</span><strong>{money(total(p),p.currency)}</strong></Link>)}</div></article>)}</div>}
    <div className="workspace-footnote">{updatedAt?'Client records synced ' + updatedAt.toLocaleTimeString():''} · Based on saved proposals; no separate client records are invented.</div>
  </>;
}
function FollowUpsSection() {
  const { proposals, loading, error, updatedAt, refresh } = useProposals();
  const pending = proposals.filter(p=>p.status==='published').sort((a,b)=>new Date(a.updated_at)-new Date(b.updated_at));
  const responded = proposals.filter(p=>['accepted','declined'].includes(p.status)).sort((a,b)=>new Date(b.updated_at)-new Date(a.updated_at));
  return <>
    <PageHeader eyebrow="CLIENT NEXT STEPS" title="Follow-ups" description="Track published proposals that are still waiting for a client decision." action={<button className="btn btn-outline" onClick={()=>refresh(true)} disabled={loading}>↻ Refresh</button>}/>
    <Notice error={error}/>
    <div className="workspace-metric-row"><div><strong>{pending.length}</strong><span>Awaiting response</span></div><div><strong>{pending.reduce((n,p)=>n+Number(p.view_count||0),0)}</strong><span>Client views</span></div><div><strong>{responded.length}</strong><span>Responses received</span></div></div>
    <section className="workspace-panel"><div className="workspace-panel-heading"><div><span className="eyebrow">ACTION REQUIRED</span><h2>Waiting for a client</h2></div><span className="workspace-count">{pending.length}</span></div>{loading?<Loading/>:pending.length===0?<Empty title="No follow-ups are due" detail="When you publish a proposal, it will appear here until the client accepts or declines."/>:<div className="followup-records">{pending.map(p=><article className="followup-record" key={p.id}><div className="followup-record-icon">↗</div><div className="followup-record-main"><h3>{p.client_name}</h3><p>{p.title}</p><small>Published {dateLabel(p.published_at)} · {p.view_count||0} client views · Updated {dateLabel(p.updated_at)}</small></div><strong>{money(total(p),p.currency)}</strong><Link className="btn btn-outline" to={'/proposals/'+p.id}>Review →</Link></article>)}</div>}</section>
    <section className="workspace-panel"><div className="workspace-panel-heading"><div><span className="eyebrow">RECENT DECISIONS</span><h2>Client responses</h2></div></div>{responded.length?<ProposalTable rows={responded}/>:<Empty title="No client responses yet" detail="Accepted and declined proposals will be listed here."/>}</section>
    <div className="workspace-footnote">{updatedAt?'Last synced ' + updatedAt.toLocaleTimeString():''} · This list updates every 8 seconds.</div>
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
    <section className="workspace-panel"><div className="workspace-panel-heading"><div><span className="eyebrow">AVAILABLE WORKFLOW</span><h2>What Claude can do</h2></div></div><div className="mcp-tool-grid"><article><b>Create proposal</b><p>Create a proposal as a draft for human review.</p></article><article><b>Update proposal</b><p>Revise an existing draft. Published proposals cannot be edited by MCP.</p></article><article><b>List proposals</b><p>Find proposals and check their current status.</p></article><article><b>Get proposal</b><p>Read proposal details and its latest activity.</p></article></div><p className="workspace-security">Publishing remains a human-only action in DealDesk. Claude does not publish proposals, and no AI model runs inside this application.</p></section>
  </>;
}
export default function WorkspaceSection({ type, session }) {
  return <div className="workspace-section-page">
    {type==='proposals'&&<ProposalsSection/>}
    {type==='clients'&&<ClientsSection/>}
    {type==='follow-ups'&&<FollowUpsSection/>}
    {type==='insights'&&<InsightsSection/>}
    {type==='claude'&&<ClaudeSection/>}
  </div>;
}
