export function getTimeGreeting(date = new Date()) {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return 'Good Morning';
  if (hour >= 12 && hour < 17) return 'Good Afternoon';
  if (hour >= 17 && hour < 21) return 'Good Evening';
  return 'Good Night';
}

export function filterAndSortProposals(proposals, { query = '', status = 'all', sort = 'updated' } = {}) {
  const needle = query.trim().toLocaleLowerCase();
  const filtered = (proposals || []).filter(proposal => {
    const matchesStatus = status === 'all' || proposal.status === status;
    const haystack = [proposal.title, proposal.client_name, proposal.client_email].filter(Boolean).join(' ').toLocaleLowerCase();
    return matchesStatus && (!needle || haystack.includes(needle));
  });
  const sorted = [...filtered];
  const byDate = (a, b) => new Date(b.updated_at || b.created_at || 0) - new Date(a.updated_at || a.created_at || 0);
  if (sort === 'total') sorted.sort((a, b) => Number(b.total || 0) - Number(a.total || 0) || byDate(a, b));
  else if (sort === 'views') sorted.sort((a, b) => Number(b.view_count || 0) - Number(a.view_count || 0) || byDate(a, b));
  else if (sort === 'title') sorted.sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
  else sorted.sort(byDate);
  return sorted;
}

export function proposalsToCsv(proposals) {
  const columns = [
    ['Proposal', p => p.title], ['Client', p => p.client_name], ['Email', p => p.client_email],
    ['Status', p => p.status], ['Total', p => Number(p.total || 0).toFixed(2)],
    ['Currency', p => p.currency], ['Views', p => Number(p.view_count || 0)],
    ['Updated', p => p.updated_at || p.created_at || '']
  ];
  const cell = value => {
    const text = String(value ?? '');
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  return [columns.map(([heading]) => cell(heading)).join(','), ...(proposals || []).map(p => columns.map(([, get]) => cell(get(p))).join(','))].join('\r\n');
}

export function buildDuplicatePayload(proposal) {
  return {
    title: String(proposal.title || 'Untitled proposal') + ' (Copy)',
    client_name: proposal.client_name || '',
    client_email: proposal.client_email || '',
    summary: proposal.summary || '',
    sections: (proposal.sections || []).map(section => ({ heading: section.heading, body: section.body })),
    line_items: (proposal.line_items || []).map(item => ({ description: item.description, quantity: Number(item.quantity), unit_price: Number(item.unit_price) })),
    currency: proposal.currency || 'USD',
    valid_until: proposal.valid_until ? String(proposal.valid_until).slice(0, 10) : '',
    terms: proposal.terms || ''
  };
}
