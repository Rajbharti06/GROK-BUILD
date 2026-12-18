// Beespatch room UI. One file, no build step. The server pushes the full room over SSE and both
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

// Files stay local to this room. Build the preview URL from the opaque ID,
// never a user-provided URL or filename.
const formats = 'image/jpeg,image/png,image/webp,video/mp4,video/webm,application/pdf,text/plain';
const validId = (id) => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
function attachmentHtml(item) {
  if (!validId(item?.id)) return '';
  const url = '/room/cafe/uploads/' + item.id;
  const name = esc(item.name);
  const preview = item.kind === 'image' ? '<img loading="lazy" src="' + url + '" alt="' + name + '">' :
    item.kind === 'video' ? '<video controls playsinline preload="metadata" src="' + url + '" aria-label="' + name + '"></video>' : '';
  return '<div class="attachment">' + preview + '<a href="' + url + '" target="_blank" rel="noopener noreferrer"' +
    (item.kind === 'file' ? ' download' : '') + '>' + (preview ? 'Open ' : 'Download ') + name + '</a></div>';
}

function picker(label, id = '') {
  return '<div class="file-picker"><label>' + esc(label) +
    '<input type="file" accept="' + formats + '"' + (id ? ' id="' + id + '"' : '') + '></label>' +
    '<div>JPG, PNG, WebP, MP4, WebM, PDF or TXT · 25 MiB max</div>' +
    '<div class="selection" role="status"></div><button data-generate>Generate illustration</button>' +
    '<button data-clear class="hidden">Clear selection</button></div>';
}
$('#requestFiles').innerHTML = picker('Attach to your request', 'requestFile');
$('#commentFiles').innerHTML = picker('Attach to this comment', 'commentFile');

function selection(box, item) {
  box.attachment = item;
  const file = box.querySelector('input').files[0];
  box.querySelector('.selection').innerHTML = attachmentHtml(item);
  box.querySelector('[data-clear]').classList.toggle('hidden', !file && !item);
}

async function submitFileAction(button, type, body = {}) {
  const group = button.closest('details, .card');
  const textBox = group.querySelector('textarea');
  const box = group.querySelector('.file-picker');
  const input = box.querySelector('input');
  const file = input.files[0];
  const text = textBox.value.trim();
  const generate = type === 'generate';
  if (generate && (!text || (textBox.id === 'requestText' && text === textBox.defaultValue.trim()))) {
    return toast('Describe your illustration in the text box first.', true);
  }
  if (!text && !file && !box.attachment) return toast('Enter a message or attach a file.', true);
  if (type === 'edit_comment' && !file && !box.attachment &&
      R.comments.find((k) => k.id === body.commentId)?.text === text) return toast('Revise the text or attach a file.', true);
  const seen = R;
  const label = button.textContent;
  const controls = group.querySelectorAll('button, textarea, input, select');
  group.setAttribute('aria-busy', 'true');
  controls.forEach((control) => { control.disabled = true; });
  try {
    if (generate || (file && !box.attachment)) {
      button.textContent = generate ? 'Drawing…' : 'Uploading…';
      const path = generate ? '/generate' : '/uploads?name=' + encodeURIComponent(file.name);
      const response = await fetch('/room/cafe' + path, {
        method: 'POST', headers: { 'content-type': generate ? 'application/json' : file.type },
        body: generate ? JSON.stringify({ type, text }) : file,
      });
      const item = await response.json();
      if (!response.ok || !validId(item.id)) return toast(item.error || 'Could not attach the file.', true);
      if (!box.isConnected) return toast('The comment changed. Review it again.', true);
      if (generate) input.value = '';
      selection(box, item);
      if (generate) return toast('Illustration ready. Review it before sending.');
    }
    button.textContent = 'Sending…';
    const sent = await act(type, { ...body, text, attachmentId: box.attachment?.id }, seen);
    if (!sent) return;
    input.value = '';
    selection(box, null);
    if (type === 'comment') { textBox.value = ''; toast('Comment sent on v' + body.version); }
    if (type === 'edit_comment') toast('Revision saved.');
  } catch {
    toast('Could not reach the room. Try again.', true);
  } finally {
    group.removeAttribute('aria-busy');
    button.textContent = label;
    controls.forEach((control) => { control.disabled = false; });
    if (R) render(R);
  }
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
  } else if (c.kind === 'hero_media') {
    label = 'Banner media · ' + esc(c.expect.mediaKind);
  } else if (c.kind === 'unchanged') {
    label = plain ? 'Menu and weekday hours · unchanged' : esc(c.label);
  } else if (c.kind === 'safe_markup') {
    label = plain ? 'No hidden code or outside links' : esc(c.label);
  }
  const old = status === 'replaced' ? ' old' : '';
  const sub = old ? `replaced by ${esc(c.supersededBy)}` : (c.from && c.from !== 'system' ? `from ${esc(c.from)}` : 'always on');
  return `<div class="chk ${status}${old}"><span class="ic">${ic}</span><span class="lbl">${label}</span><span class="id">${esc(c.id)} · ${sub}</span></div>`;
}

function pinStep(pin) {
  if (pin.needsHuman) return 'Revise this pin so the lead can dispatch it, or close it.';
  if (R.plan?.forComment === pin.id && R.plan.status === 'failed') {
    return ROLE === 'lead' ? 'Retry or discard the failed build from the plan.' : 'The lead needs to retry or discard this build.';
  }
  if (pin.status === 'dispatched') return 'The agents are working on this change.';
  return ROLE === 'lead' ? 'Dispatch this pin to build the change.' : 'The lead needs to dispatch this pin for a new build.';
}

function renderSignoff(version) {
  const approval = R.approvals.find((a) => a.version === sel);
  const included = version.forComment || R.comments.find((k) => k.resolvedIn === sel)?.id;
  const signed = $('#approved');
  signed.classList.toggle('hidden', !approval);
  signed.textContent = approval ? 'Approved v' + sel + (included ? ' · Pin ' + included : '') +
    ' · ' + approval.by + ' · ' + fmtTime(approval.at) : '';

  const pending = R.comments.filter((k) => k.version === sel && k.status !== 'resolved' && k.status !== 'closed');
  const guide = $('#pinGuidance');
  guide.classList.toggle('hidden', !pending.length);
  if (pending.length) {
    const title = approval ? 'v' + sel + ' stays approved. New feedback needs a separate build.'
      : sel !== R.current ? 'Feedback on v' + sel + ' does not block sign-off on v' + R.current + '.'
      : sel === 0 ? 'Changes requested on the original site.'
      : 'Sign-off is paused for v' + sel + '. Review the next build before approving.';
    const rows = pending.map((k) => {
      const snippet = k.text.length > 84 ? k.text.slice(0, 83) + '…' : k.text;
      const target = k.row || (k.section === 'hero' ? 'Top banner' : k.section);
      return '<p><button data-show-pin="' + esc(k.id) + '">View ' + esc(k.id) + ' · ' + esc(target) +
        '</button>“' + esc(snippet) + '”' + (k.attachment ? ' · ' + esc(k.attachment.name) : '') + ' ' + pinStep(k) + '</p>';
    });
    setHTML(guide, '<strong>' + title + '</strong>' + rows.join(''));
  }

  const btn = $('#approve');
  const allPass = sel > 0 && Object.values(version.checks || {}).every((s) => s === 'pass');
  btn.classList.toggle('hidden', ROLE !== 'client' || sel === 0);
  btn.textContent = (approval ? 'Approved v' : 'Approve v') + sel;
  if (pending.length) btn.setAttribute('aria-describedby', 'pinGuidance');
  else btn.removeAttribute('aria-describedby');
  btn.disabled = !allPass || !!approval || R.building || sel !== R.current || pending.length > 0 ||
    !!R.lastFailure || (R.plan && (R.plan.status !== 'built' || R.plan.version !== sel));
}

function render(state) {
  R = state;
  document.body.classList.toggle('offline', R.model === 'offline template');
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

  renderSignoff(version);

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
  $('#sendRequest').disabled = R.building || !!$('#sendRequest').closest('[aria-busy="true"]');
  setHTML($('#sharedFile'), R.brief?.attachment ? '<p class="muted">Shared with the team</p>' + attachmentHtml(R.brief.attachment) : '');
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
  const close = `<button data-close="${esc(k.id)}" ${disabled}>${ROLE === 'lead' ? 'Won’t do' : 'Withdraw pin'}</button>`;
  if (k.needsHuman) {
    return `<p role="status">${esc(k.needsHuman)} Revise this pin before sending it again.</p>
      <details>
        <summary>Revise pin</summary>
        <textarea rows="3" maxlength="400" aria-label="Revise pin ${esc(k.id)}">${esc(k.text)}</textarea>
        ${picker(k.attachment ? 'Replace attached file' : 'Attach to this revision')}
        <button data-revise="${esc(k.id)}" ${disabled}>Save revision</button>
      </details>${close}`;
  }
  return (withDispatch ? `<button class="gold" data-dispatch="${esc(k.id)}" ${disabled}>Dispatch to agents</button> ` : '') + close;
}

function commentsHtml(withDispatch) {
  return R.comments.slice().reverse().map((k) => `
    <div class="comment ${esc(k.status)}" data-comment="${esc(k.id)}" tabindex="-1">
      <div>${esc(k.text)}</div>
      ${attachmentHtml(k.attachment)}
      <div class="meta">${esc(k.id)} · ${esc(k.by)} on v${k.version}${k.row ? ` · ${esc(k.row)} row` : ` · #${esc(k.section)}`} · ${k.status === 'resolved' ? `resolved in v${k.resolvedIn} ✓` : k.status === 'closed' ? `closed by ${esc(k.closedBy)}` : esc(k.status)}</div>
      ${pinActions(k, withDispatch)}
    </div>`).join('');
}

function renderLead() {
  setHTML($('#briefCard'), `<h3>Client brief</h3>${R.brief ? `<p>“${esc(R.brief.text)}”</p>${attachmentHtml(R.brief.attachment)}<p class="muted">${esc(R.brief.by)} · ${fmtTime(R.brief.at)}</p>` : '<p class="muted">Waiting for the client to ask for a change.</p>'}`);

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
      plan += `<label class="muted" for="reviewer">Reviewer</label><input id="reviewer" value="${esc(R.clientName)}"><button class="primary" id="approvePlan" ${R.building ? 'disabled' : ''}>Approve &amp; build</button> <button id="discard" ${R.building ? 'disabled' : ''}>Discard plan</button>`;
    }
    if (p.status === 'failed') {
      plan += `<p style="color:var(--bad)">Build stopped. ${esc((R.lastFailure?.checks || []).map((c) => `${c.id} ${c.message}`).join('; '))}</p><button class="gold" id="retry">Retry</button> <button id="discard">Discard plan</button>`;
    }
  }
  setHTML($('#planCard'), plan);
  setHTML($('#commentsCard'), `<h3>Client comments</h3>${commentsHtml(true) || '<p class="muted">No comments yet.</p>'}`);
}

// ------------------------------------------------------------------ events
document.addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.showPin) {
    const pin = [...document.querySelectorAll('[data-comment]')].find((el) => el.dataset.comment === t.dataset.showPin);
    if (!pin) return;
    const revision = pin.querySelector('details');
    if (revision) revision.open = true;
    pin.focus({ preventScroll: true });
    pin.scrollIntoView({ block: 'center' });
    return;
  }
  if (t.hasAttribute('data-clear')) {
    const box = t.closest('.file-picker');
    box.querySelector('input').value = '';
    selection(box, null);
    return;
  }
  if (t.hasAttribute('data-generate')) return submitFileAction(t, 'generate');
  if (t.dataset.v) { sel = Number(t.dataset.v); render(R); return; }
  if (t.dataset.revise) {
    return submitFileAction(t, 'edit_comment', { commentId: t.dataset.revise });
  }
  if (t.dataset.close) {
    t.disabled = true;
    const pin = R.comments.find((k) => k.id === t.dataset.close);
    if (!await act('close_comment', {
      commentId: t.dataset.close, seenText: pin?.text, seenAttachmentId: pin?.attachment?.id ?? null,
    })) t.disabled = false;
    return;
  }
  if (t.dataset.dispatch) {
    t.disabled = true;
    const commentId = t.dataset.dispatch;
    const pin = R.comments.find((k) => k.id === commentId);
    if (!await act('dispatch_comment', { commentId, seenText: pin?.text, seenAttachmentId: pin?.attachment?.id ?? null })) t.disabled = false;
    return;
  }
  switch (t.id) {
    case 'sendRequest': return submitFileAction(t, 'request');
    case 'sendComment': {
      const [section, row] = $('#commentTarget').value.split('|');
      return submitFileAction(t, 'comment', { version: sel, section, row: row || null });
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
    case 'discard': t.disabled = true; if (!await act('discard_plan')) t.disabled = false; break;
    case 'retry': t.disabled = true; await act('retry'); break;
    case 'approve': t.disabled = true; await act('approve_version', { version: sel }); break;
    case 'reset': if (confirm('Reset the demo room to the original site?')) await act('reset'); break;
  }
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'compare') render(R);
  if (e.target.id === 'commentTarget') e.target.dataset.chosen = 'true';
  if (e.target.type !== 'file') return;
  const input = e.target;
  const file = input.files[0];
  if (file && (!formats.split(',').includes(file.type) || !file.size || file.size > 25 * 1024 * 1024)) {
    input.value = '';
    toast('Select a supported, non-empty file of up to 25 MiB.', true);
  } else if (file) {
    const request = $('#requestText');
    if (input.id === 'requestFile' && request.value === request.defaultValue) request.value = '';
    if (input.id === 'commentFile' && !$('#commentTarget').dataset.chosen && !$('#commentText').value.trim() && /^(image|video)\//.test(file.type)) {
      $('#commentTarget').value = 'hero|';
      toast('Top banner selected. You can change the comment location.');
    }
  }
  selection(input.closest('.file-picker'), null);
});

connect();
