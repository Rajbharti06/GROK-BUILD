// Dispatch room UI. One file, no build step. The server pushes the full room over SSE and both
// browsers re-render from it, so the client and lead views can't drift apart.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ROOM = location.pathname.split('/')[2] || 'cafe';
const ROLE = new URLSearchParams(location.search).get('as') === 'client' ? 'client' : 'lead';
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

let R = null;          // room state from the server
let sel = null;        // selected version number
let lastCurrent = null;
const memo = {};       // last rendered html per card, so typing isn't wiped by a re-render

function setHTML(el, html) { if (memo[el.id] !== html) { memo[el.id] = html; el.innerHTML = html; } }

function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast' + (bad ? ' bad' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), 4200);
}

async function act(type, body = {}, seen = R) {
  const previous = R;
  const by = ROLE === 'client' ? R?.clientName : R?.leadName;
  const r = await fetch(`/room/${ROOM}/actions`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type, by, seenVersion: seen?.current ?? 0, seenPlan: seen?.plan?.at, ...body }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    toast(j.error || r.statusText, true);
    if (j.room && R === previous) render(j.room);
    return null;
  }
  // The event stream can finish a build before its initiating POST returns.
  if (R === previous) render(j);
  return j;
}

// ------------------------------------------------------------------ live updates (SSE, poll fallback)
function connect() {
  const es = new EventSource(`/room/${ROOM}/events`);
  es.addEventListener('room', (e) => render(JSON.parse(e.data)));
  es.onerror = () => { es.close(); poll(); setTimeout(connect, 3000); };
}
async function poll() {
  const previous = R;
  try {
    const r = await fetch(`/room/${ROOM}`, { headers: { accept: 'application/json' } });
    if (!r.ok) return;
    const snapshot = await r.json();
    if (R === previous) render(snapshot);
  } catch { /* offline */ }
}

// ------------------------------------------------------------------ preview frames
// Versions never change once written, so cache them. srcdoc + sandbox (no allow-scripts) keeps
// agent-written HTML inert while #booking links still scroll inside the frame.
const pages = new Map();
async function loadFrame(frame, n) {
  const key = `${n}@${R.versions.find((v) => v.n === n)?.at}`; // reset reuses numbers
  if (!pages.has(key)) {
    const r = await fetch(`/room/${ROOM}/v/${n}`);
    if (!r.ok) return;
    pages.set(key, await r.text());
  }
  if (frame.dataset.key !== key) return;
  frame.onload = () => {
    const doc = frame.contentDocument;
    doc?.addEventListener('click', (e) => {
      const link = e.target.closest('a[href^="#"]');
      if (!link) return;
      e.preventDefault();
      doc.getElementById(link.hash.slice(1))?.scrollIntoView();
    });
  };
  frame.srcdoc = pages.get(key);
}

// ------------------------------------------------------------------ render
const fmtTime = (iso) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

function changeLabel(c) {
  const [a1, a2] = String(c.change.from).split('–');
  const [b1, b2] = String(c.change.to).split('–');
  const row = esc(c.expect.row);
  if (a1 === b1 && a2 && b2) return `${row} closing time · <span class="chg">${esc(a2)} → ${esc(b2)}</span>`;
  if (a2 === b2 && a1 && b1) return `${row} opening time · <span class="chg">${esc(a1)} → ${esc(b1)}</span>`;
  return `${row} hours · <span class="chg">${esc(c.change.from)} → ${esc(c.change.to)}</span>`;
}

function checkLine(c, status, plain) {
  const ic = status === 'pass' ? '✓' : status === 'fail' ? '✗' : status === 'replaced' ? '–' : '·';
  let label = esc(c.label || c.id);
  if (c.kind === 'text_in_section') {
    label = c.change
      ? changeLabel(c)
      : `${esc(c.expect.row)} hours · <span class="chg">${esc(c.expect.value)}</span>`;
  } else if (c.kind === 'link_target_exists') {
    label = `“${esc(c.expect.label)}” goes to the ${esc(c.expect.href.slice(1))} section`;
  } else if (c.kind === 'section_theme') {
    label = `Hero theme · ${esc(c.expect.theme)}`;
  } else if (c.kind === 'unchanged') {
    label = plain ? 'Menu and weekday hours · unchanged' : esc(c.label);
  } else if (c.kind === 'safe_markup') {
    label = plain ? 'No hidden code or outside links' : esc(c.label);
  }
  const old = status === 'replaced' ? ' old' : '';
  const sub = old ? `replaced by ${esc(c.supersededBy)}` : (c.from && c.from !== 'system' ? `from ${esc(c.from)}` : 'always on');
  return `<div class="chk ${status}${old}"><span class="ic">${ic}</span><span class="lbl">${label}</span><span class="id">${esc(c.id)} · ${sub}</span></div>`;
}

function render(state) {
  R = state;
  if (lastCurrent !== R.current) { sel = R.current; lastCurrent = R.current; }
  if (!R.versions.some((v) => v.n === sel)) sel = R.current;
  const version = R.versions.find((v) => v.n === sel);
  const me = ROLE === 'client' ? `Client · ${R.clientName}` : `Lead · ${R.leadName}`;

  // header
  $('#role').textContent = me;
  const w = R.waitingOn;
  const wEl = $('#waiting');
  wEl.textContent = w === 'nobody' ? 'Signed off' : w === ROLE ? 'Your turn' : `Waiting on: ${w === 'agents' ? 'Agents' : w === 'client' ? R.clientName : 'Lead'}`;
  wEl.className = 'waiting' + (w === ROLE ? ' you' : '') + (w === 'agents' ? ' agents' : '');
  $('#model').textContent = R.model === 'offline template' || R.model.startsWith('Grok Build') ? R.model : `Grok · ${R.model}`;
  const other = ROLE === 'client' ? 'lead' : 'client';
  $('#switch').textContent = `Open ${other} view ↗`;
  $('#switch').href = location.pathname === '/plain' ? `/plain?as=${other}` : `/room/${ROOM}?as=${other}`;
  $('#switch').target = '_blank';

  // versions
  setHTML($('#versions'), R.versions.map((v) => {
    const vals = Object.values(v.checks || {});
    const mark = v.n === 0 ? '' : vals.every((s) => s === 'pass') ? ' <span class="ok">✓</span>' : ' <span class="bad">✗</span>';
    const appr = R.approvals.some((a) => a.version === v.n) ? ' ★' : '';
    return `<button data-v="${v.n}" class="${v.n === sel ? 'on' : ''}">v${v.n}${mark}${appr}</button>`;
  }).join(''));

  // frames
  const compare = $('#compare').checked && version.parent != null;
  $('#frames').classList.toggle('two', compare);
  $('#beforeFig').classList.toggle('hidden', !compare);
  const want = (n) => `${n}@${R.versions.find((v) => v.n === n)?.at}`;
  if (compare && $('#before').dataset.key !== want(version.parent)) { $('#before').dataset.key = want(version.parent); loadFrame($('#before'), version.parent); }
  if ($('#after').dataset.key !== want(sel)) { $('#after').dataset.key = want(sel); loadFrame($('#after'), sel); }
  $('#beforeCap').textContent = `v${version.parent} · before`;
  $('#afterCap').textContent = `v${sel} · ${version.n === 0 ? 'original site' : `built by ${version.by}${version.source === 'offline template' ? ' (offline template)' : ''}`}${sel === R.current ? ' · latest' : ''}`;

  // approval
  const approval = R.approvals.find((a) => a.version === sel);
  $('#approved').classList.toggle('hidden', !approval);
  if (approval) $('#approved').textContent = `Approved v${approval.version} · ${approval.by} · ${fmtTime(approval.at)}`;
  const btn = $('#approve');
  const allPass = sel > 0 && Object.values(version.checks || {}).every((s) => s === 'pass');
  btn.classList.toggle('hidden', ROLE !== 'client' || sel === 0);
  btn.textContent = approval ? `Approved v${sel}` : `Approve v${sel}`;
  btn.disabled = !allPass || !!approval || R.building || sel !== R.current || (R.plan && R.plan.status !== 'built');

  // panels
  const reply = R.plannerReply?.forComment ? null : R.plannerReply;
  $('#plannerReply').classList.toggle('hidden', !reply);
  if (reply) {
    const title = reply.kind === 'error' ? 'Planner unavailable' : reply.source === 'grok build' ? 'Grok Build · Planner' : 'Planner';
    setHTML($('#plannerReply'), '<h3>' + title + '</h3><p>' + esc(reply.text) + '</p>');
  }
  $('#clientPanel').classList.toggle('hidden', ROLE !== 'client');
  $('#leadPanel').classList.toggle('hidden', ROLE !== 'lead');
  $('#leadTools').classList.toggle('hidden', ROLE !== 'lead');
  $('#sendRequest').disabled = R.building;
  $('#commentVersion').textContent = `v${sel}`;
  if (!$('#commentTarget').options.length) {
    $('#commentTarget').innerHTML = DAYS.map((d) => `<option value="hours|${d}" ${d === 'Sunday' ? 'selected' : ''}>Opening hours · ${d} row</option>`).join('')
      + '<option value="hero|">Top banner</option><option value="menu|">Menu</option><option value="booking|">Booking section</option>';
  }
  if (ROLE === 'lead') renderLead();
  else setHTML($('#clientComments') || $('#clientPanel').appendChild(Object.assign(document.createElement('div'), { id: 'clientComments', className: 'card' })),
    `<h3>Your comments</h3>${commentsHtml(false) || '<p class="muted">No comments yet.</p>'}`);

  // ledger: status as of the selected version
  const checks = sel === R.current ? R.checks : R.checks.filter((c) => c.from === 'system' || c.id in version.checks);
  const ledgerRows = checks.map((c) => {
    const st = version.checks?.[c.id] ?? (c.supersededBy ? 'replaced' : 'pending');
    return checkLine(c, st, ROLE === 'client');
  });
  setHTML($('#ledger'), ledgerRows.join('') || '<p class="muted">No checks yet.</p>');

  // feed
  const feed = $('#feed');
  const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 40;
  setHTML(feed, R.activity.slice(-80).map((e) => `<div class="ev ${esc(e.agent)} ${esc(e.tone)}"><span class="time">${fmtTime(e.at).slice(0, 8)}</span><span class="ag">${esc(e.agent)}</span><span class="msg">${esc(e.text)}${e.source ? ` <span class="src">[${esc(e.source)}]</span>` : ''}</span></div>`).join(''));
  if (nearBottom) feed.scrollTop = feed.scrollHeight;
}

function pinActions(k, withDispatch) {
  if (k.status !== 'open') return '';
  const disabled = R.building ? 'disabled' : '';
  if (k.needsHuman) {
    return `<p role="status">${esc(k.needsHuman)} Revise this pin before sending it again.</p>
      <details>
        <summary>Revise pin</summary>
        <textarea rows="3" maxlength="400" aria-label="Revise pin ${esc(k.id)}">${esc(k.text)}</textarea>
        <button data-revise="${esc(k.id)}" ${disabled}>Save revision</button>
      </details>`;
  }
  return withDispatch ? `<button class="gold" data-dispatch="${esc(k.id)}" ${disabled}>Dispatch to agents</button>` : '';
}

function commentsHtml(withDispatch) {
  return R.comments.slice().reverse().map((k) => `
    <div class="comment ${k.status}">
      <div>${esc(k.text)}</div>
      <div class="meta">${esc(k.id)} · ${esc(k.by)} on v${k.version}${k.row ? ` · ${esc(k.row)} row` : ` · #${esc(k.section)}`} · ${k.status === 'resolved' ? `resolved in v${k.resolvedIn} ✓` : esc(k.status)}</div>
      ${pinActions(k, withDispatch)}
    </div>`).join('');
}

function renderLead() {
  setHTML($('#briefCard'), `<h3>Client brief</h3>${R.brief ? `<p>“${esc(R.brief.text)}”</p><p class="muted">${esc(R.brief.by)} · ${fmtTime(R.brief.at)}</p>` : '<p class="muted">Waiting for the client to ask for a change.</p>'}`);

  const p = R.plan;
  let plan = '<h3>Plan</h3>';
  if (!p) {
    const last = R.activity.findLast((event) => event.agent === 'Planner');
    plan += '<p class="muted">' + (!last?.forComment && last?.text.startsWith('Needs a human') ? esc(last.text) : 'The Planner will propose tasks here.') + '</p>';
  }
  else {
    plan += `<p class="muted">Status: <b>${esc(p.status)}</b>${p.forComment ? ` · from ${esc(p.forComment)}` : ''} · <span class="src">${esc(p.source)}</span></p>`;
    if (p.outOfScope) plan += '<p class="muted">Needs a human — ' + esc(p.outOfScope) + '</p>';
    plan += p.tasks.map((t) => `
      <div class="task">
        <div class="t">${esc(t.id)} · ${esc(t.text)}</div>
        <div class="exp">check: ${esc(t.expectation.kind)} ${t.expectation.row ? `${esc(t.expectation.row)} = ${esc(t.expectation.value)}` : `${esc(t.expectation.label || t.expectation.theme || '')} ${esc(t.expectation.href || '')}`}</div>
        ${p.status === 'proposed' && !t.restore && t.expectation.kind === 'text_in_section' ? `<input data-edit="${esc(t.id)}" aria-label="${esc(t.expectation.row)} hours" value="${esc(t.expectation.value)}" title="Change the hours before approving">` : ''}
      </div>`).join('');
    if (p.status === 'proposed') {
      plan += `<label class="muted" for="reviewer">Reviewer</label><input id="reviewer" value="${esc(R.clientName)}"><button class="primary" id="approvePlan" ${R.building ? 'disabled' : ''}>Approve &amp; build</button>`;
    }
    if (p.status === 'failed') {
      plan += `<p style="color:var(--bad)">Build stopped. ${esc((R.lastFailure?.checks || []).map((c) => `${c.id} ${c.message}`).join('; '))}</p><button class="gold" id="retry">Retry</button>`;
    }
  }
  setHTML($('#planCard'), plan);
  setHTML($('#commentsCard'), `<h3>Client comments</h3>${commentsHtml(true) || '<p class="muted">No comments yet.</p>'}`);
}

// ------------------------------------------------------------------ events
document.addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.v) { sel = Number(t.dataset.v); render(R); return; }
  if (t.dataset.revise) {
    const commentId = t.dataset.revise;
    const text = t.closest('details').querySelector('textarea').value.trim();
    if (!text || text === R.comments.find((k) => k.id === commentId)?.text) return toast('Change the pin text first.', true);
    t.disabled = true;
    try { await act('edit_comment', { commentId, text }); }
    finally { t.disabled = false; }
    return;
  }
  if (t.dataset.dispatch) {
    t.disabled = true;
    const commentId = t.dataset.dispatch;
    await act('dispatch_comment', { commentId, seenText: R.comments.find((k) => k.id === commentId)?.text });
    return;
  }
  switch (t.id) {
    case 'sendRequest': {
      const text = $('#requestText').value.trim();
      if (text) { t.disabled = true; await act('request', { text }); }
      break;
    }
    case 'sendComment': {
      const text = $('#commentText').value.trim();
      if (!text) return toast('Write a comment first.');
      const [section, row] = $('#commentTarget').value.split('|');
      if (await act('comment', { version: sel, section, row: row || null, text })) { $('#commentText').value = ''; toast(`Comment sent on v${sel}`); }
      break;
    }
    case 'approvePlan': {
      const reviewer = $('#reviewer')?.value;
      const edits = [...document.querySelectorAll('[data-edit]')].map((input) => ({ taskId: input.dataset.edit, value: input.value }));
      t.disabled = true;
      // Only approve the plan reviewed here, including edits this click saved.
      let seen = R;
      for (const edit of edits) {
        const previous = seen.plan?.tasks.find((task) => task.id === edit.taskId);
        if (previous?.expectation.value === edit.value) continue;
        seen = await act('edit_plan', edit, seen);
        if (!seen) { t.disabled = false; return; }
      }
      if (!await act('approve_plan', { reviewer }, seen)) t.disabled = false;
      break;
    }
    case 'retry': t.disabled = true; await act('retry'); break;
    case 'approve': t.disabled = true; await act('approve_version', { version: sel }); break;
    case 'reset': if (confirm('Reset the demo room to the original site?')) await act('reset'); break;
  }
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'compare') render(R);
});

connect();
