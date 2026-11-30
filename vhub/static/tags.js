'use strict';
// The same taxonomy powers account-wide filters and the per-video editor.
const editor = {video:null, assigned:new Set(), renaming:null, busy:false, changed:false, revision:0};

function renderFilters() {
  const filters = $('#tag-filters');
  filters.innerHTML = state.tags.map(tag => {
    const selected = state.tagIDs.has(tag.id);
    return `<button class="chip ${selected?'active':''}" data-filter-tag="${tag.id}" aria-pressed="${selected}">${escapeHTML(tag.name)}</button>`;
  }).join('') || '<span class="tag-hint">Create your first tag to organize your videos.</span>';
  if (state.tagIDs.size) filters.insertAdjacentHTML('beforeend', '<button class="text-button" data-clear-tags>Clear tag filters</button>');
}
async function refreshTags() {
  const {items} = await api('/api/tags');
  state.tags = items;
  for (const id of state.tagIDs) if (!items.some(t=>t.id===id)) state.tagIDs.delete(id);
  renderFilters();
}
function renderEditor() {
  $('#tag-title').textContent = editor.video ? 'Edit video tags' : 'Manage tags';
  $('#tag-context').textContent = editor.video ? `Select tags for “${editor.video.title}”. New tags are assigned to this video automatically.` : 'Tags belong to the whole library. Filtering by multiple tags shows videos that have all of them.';
  $('#tag-list').innerHTML = state.tags.map(({id,name}) => {
    if (editor.video) {
      const on = editor.assigned.has(id);
      return `<div class="tag-row"><button class="chip ${on?'active':''}" aria-pressed="${on}" data-assign="${id}">${on?'✓':'+'} ${escapeHTML(name)}</button></div>`;
    }
    if (editor.renaming===id) return `<form class="tag-row" data-rename-form="${id}"><input class="text-field" aria-label="New tag name" value="${escapeHTML(name)}" maxlength="64" required><button class="secondary-button">Save</button><button type="button" class="text-button" data-cancel>Cancel</button></form>`;
    return `<div class="tag-row"><span class="tag-label">${escapeHTML(name)}</span><button class="text-button" data-rename="${id}" aria-label="Rename ${escapeHTML(name)}">Rename</button><button class="text-button danger" data-delete="${id}" aria-label="Delete ${escapeHTML(name)}">Delete</button></div>`;
  }).join('') || '<p class="tag-hint">No tags yet.</p>';
}
async function openTags(videoID=null) {
  const revision = ++editor.revision;
  try {
    const [, result] = await Promise.all([refreshTags(), videoID ? api(`/api/videos?ids=${videoID}`) : null]);
    if (revision!==editor.revision) return;
    if (videoID&&!result.items.length) throw new Error('Video not found.');
    editor.video = result?.items[0];
    editor.assigned = new Set(editor.video?.tags.map(t=>t.id));
    editor.renaming = null;
    editor.changed = false;
    $('#tag-name').value = '';
    renderEditor();
    $('#tag-dialog').showModal();
  } catch (error) {toast(error.message);}
}
async function mutateTags(action) {
  if (editor.busy) return;
  editor.busy = true;
  const previousFocus = document.activeElement.dataset.assign;
  $('#tag-dialog').setAttribute('aria-busy', 'true');
  $('#tag-dialog').querySelectorAll('button,input').forEach(el=>el.disabled=true);
  try {await action();editor.changed=true;}
  catch (error) {toast(error.message);}
  finally {
    try {await refreshTags();renderEditor();} catch(error){toast(error.message);}
    editor.busy = false;
    $('#tag-dialog').removeAttribute('aria-busy');
    $('#tag-dialog').querySelectorAll('button,input').forEach(el=>el.disabled=false);
    if (previousFocus) $(`[data-assign="${previousFocus}"]`)?.focus();
  }
}
async function assignTag(videoID, tagID, on) {
  await api(`/api/videos/${videoID}/tags/${tagID}`, on?'PUT':'DELETE');
  if (on) editor.assigned.add(tagID); else editor.assigned.delete(tagID);
}
$('#manage-tags').addEventListener('click', ()=>openTags());
$('#player-tags').addEventListener('click', ()=>{if(state.current)openTags(state.current.id);});
$('#tag-close').addEventListener('click', ()=>$('#tag-dialog').close());
$('#tag-dialog').addEventListener('cancel', event=>{if(editor.busy)event.preventDefault();});
$('#tag-dialog').addEventListener('close', ()=>{editor.revision++;if(editor.changed)loadVideos();});
document.addEventListener('click', event=>{
  const b = event.target.closest('button');
  if (!b) return;
  if (b.dataset.editTags) openTags(b.dataset.editTags);
  if (b.hasAttribute('data-clear-tags')) {state.tagIDs.clear();renderFilters();loadVideos();}
  if (b.dataset.filterTag) {
    const id = Number(b.dataset.filterTag);
    if (!state.tagIDs.delete(id)) state.tagIDs.add(id);
    renderFilters();loadVideos();
    $(`[data-filter-tag="${id}"]`).focus();
  }
});
$('#tag-create').addEventListener('submit', event=>{
  event.preventDefault();
  const name = $('#tag-name').value, videoID = editor.video?.id;
  mutateTags(async()=>{
    const tag = await api('/api/tags','POST',{name});
    $('#tag-name').value = '';
    if (videoID) await assignTag(videoID, tag.id, true);
  });
});
$('#tag-list').addEventListener('submit',event=>{
  event.preventDefault();
  const form = event.target;
  mutateTags(async()=>{
    await api(`/api/tags/${form.dataset.renameForm}`,'PATCH',{name:form.querySelector('input').value});
    editor.renaming = null;
  });
});
$('#tag-list').addEventListener('click',event=>{
  const b = event.target.closest('button');
  if (!b||editor.busy) return;
  if (b.dataset.rename) {
    editor.renaming = Number(b.dataset.rename);renderEditor();$('#tag-list input').select();
  } else if (b.hasAttribute('data-cancel')) {
    editor.renaming = null;renderEditor();
  } else if (b.dataset.delete) {
    const tag = state.tags.find(t=>t.id===Number(b.dataset.delete));
    if (confirm(`Delete “${tag.name}” from the library and all its videos?`)) mutateTags(()=>api(`/api/tags/${tag.id}`,'DELETE'));
  } else if (b.dataset.assign) {
    const id = Number(b.dataset.assign);
    mutateTags(()=>assignTag(editor.video.id, id, !editor.assigned.has(id)));
  }
});
refreshTags().catch(error=>toast(error.message));
