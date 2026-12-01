'use strict';

const byId = id => document.getElementById(id);
const field = (tag, attrs = {}, ...children) => {
  const el = document.createElement(tag);
  for (const [key, val] of Object.entries(attrs)) {
    if (key.startsWith('on')) el.addEventListener(key.slice(2), val);
    else if (key === 'class') el.className = val;
    else if (val !== null && val !== undefined) el.setAttribute(key, String(val));
  }
  el.append(...children);
  return el;
};
const label = (text, input) => field('label', {}, text, input);
const button = (text, click, style = '') => field('button', {type:'button',class:style,onclick:click}, text);
const paragraph = (text, style = 'hint') => field('p', {class:style}, text);
const heading = (text, level = 'h2') => field(level, {}, text);
const money = value => value == null ? '—' : 'RM ' + Number(value).toLocaleString('en-MY',{minimumFractionDigits:2,maximumFractionDigits:2});
const num = value => value == null ? '—' : Number(value).toLocaleString('en-MY',{maximumFractionDigits:4});
const percent = value => value == null ? '—' : Number(value).toFixed(2) + '%';
const stat = (name, value) => field('div',{class:'stat-line'},field('dt',{},name),field('dd',{},value));
const fold = (title, ...els) => field('details',{},field('summary',{},title),field('div',{class:'pad'},...els));
function select(options, selected, change) {
  const node = field('select');
  for (const option of options) {
    const [value,text] = Array.isArray(option) ? option : [option,option];
    node.add(new Option(text, value, false, String(value) === String(selected)));
  }
  if (change) node.addEventListener('change', () => change(node.value));
  return node;
}
const staffReadOnly = () => account.role === 'staff' && tab !== 'movements';
function quantity(name, value, change) {
  const input = field('input',{type:'number',min:'0',step:'any',inputmode:'decimal',placeholder:'—','aria-label':name});
  input.disabled = !!state.locked || staffReadOnly();
  input.value = value ?? '';
  input.addEventListener('input', () => {
    if (!input.validity.valid || (input.value && !Number.isFinite(input.valueAsNumber))) {
      showNotice('Enter a number of zero or more. Your previous valid amount is retained.');
      return;
    }
    clearNotice();
    change(input.value === '' ? null : input.valueAsNumber);
  });
  return input;
}
function setKey(obj,key,value) {
  if (value == null || value === '') delete obj[key];
  else obj[key] = value;
}
async function api(url, method = 'GET', body) {
  const options = {method, credentials:'same-origin',cache:'no-store'};
  if (method !== 'GET') options.headers = {'Content-Type':'application/json'};
  if (body !== undefined) options.body = JSON.stringify(body);
  const res = await fetch(url, options);
  if (!res.ok) {
    const message = await res.json().catch(() => ({}));
    const error = new Error(message.error || 'Request failed (' + res.status + ').');
    error.status = res.status;
    throw error;
  }
  return res.status === 204 ? {} : res.json();
}
let catalog, state, version = 0, tab = 'counts', movement = 'purchases', docIndex = 0, scanResult = null;
let group = '', query = '', limit = 15, revision = 0, stored = 0, timer, pending, conflicted = false;
let reportToken = 0, lastReport = null, authMode = 'login', review = false, switching = false;
const periodQuery = () => '?' + new URLSearchParams({outlet:state.outlet,month:state.month});
function showNotice(text) { byId('notice').textContent = text; byId('notice').hidden = false; }
function clearNotice() { byId('notice').hidden = true; }
function saveStatus(text) { byId('save-status').textContent = text; }
function touch() {
  revision++;
  lastReport = null;
  saveStatus('Unsaved changes');
  clearTimeout(timer);
  timer = setTimeout(() => flush().catch(() => {}), 650);
}
async function flush() {
  clearTimeout(timer);
  while (pending) await pending;
  if (conflicted) throw new Error('A newer copy of this period is on the server.');
  if (stored === revision) return;
  const current = revision;
  saveStatus('Saving…');
  pending = api('/api/state' + periodQuery(),'PUT',{state,version}).then(result => {
    version = result.version;
    stored = current;
    saveStatus(stored === revision ? 'Saved' : 'Unsaved changes');
    byId('recovery').hidden = true;
  }).catch(err => {
    conflicted = err.status === 409;
    saveStatus('Changes unsaved');
    const box = byId('recovery');
    box.replaceChildren(paragraph(err.message,''),
      ...(conflicted ? [button('Download local draft', () => downloadDraft()),button('Load server copy',() => {
        if (window.confirm('Replace these local changes with the latest saved copy?')) location.reload();
      })] : [button('Retry saving',() => flush().catch(() => {}))]));
    box.hidden = false;
    throw err;
  }).finally(() => { pending = null; });
  await pending;
  if (revision !== stored) await flush();
}
function downloadDraft() {
  const url = URL.createObjectURL(new Blob([JSON.stringify(state,null,2)],{type:'application/json'}));
  const a = field('a',{href:url,download:'outlet-draft-' + state.month + '.json'});
  a.click();
  setTimeout(() => URL.revokeObjectURL(url),1000);
}
window.addEventListener('beforeunload', event => { if (revision !== stored) {event.preventDefault();event.returnValue='';} });
document.addEventListener('visibilitychange', () => { if (document.hidden && state) flush().catch(() => {}); });
async function loadPeriod(outlet,month) {
  if (!outlet || !/^\d{4}-\d{2}$/.test(month) || switching) return;
  const pane = byId('workspace');
  switching = true;
  pane.inert = true;
  try {
    if (state) await flush();
    const result = await api('/api/state?' + new URLSearchParams({outlet,month}));
    state = Object.assign({counts:{},purchases:[],transfersIn:{},transfersOut:{},rawWaste:[],completedWaste:[],opening:{}},result.state || {},{outlet,month});
    takeId = (closingTake() || state.stockTakes[0])?.id;
    byId('brand-name').textContent=outlet.replace(/^CHAGEE MY /,'').toLowerCase().replace(/\b\w/g,c=>c.toUpperCase());
    byId('mast-month').textContent=new Intl.DateTimeFormat('en-GB',{month:'short',year:'numeric'}).format(new Date(month+'-01T12:00:00'));
    syncClosing();
    version = result.version;
    revision = stored = docIndex = 0;
    scanResult = null;
    lastReport = null;
    review = false;
    resetFilters();
    clearNotice();
    render();
    saveStatus('Saved');
  } catch (err) {
    showNotice(err.message);
    if (state) {byId('outlet').value = state.outlet;byId('month').value = state.month;}
  } finally {pane.inert = false;switching = false;}
}
let takeId;
const currentTake = () => state.stockTakes.find(t => t.id === takeId);
const closingTake = () => state.stockTakes.find(t => t.monthEnd);
function syncClosing() { state.counts = closingTake()?.counts ?? {}; }
function resetFilters() { group = ''; query = ''; limit = 15; }
function render() {
  reportToken++;
  const title = {counts:review ? 'Review stock count' : 'Stock count',usage:'Stock Usage',movements:'Stock movements',cogs:'COGS report',export:'Export'};
  byId('title').textContent = title[tab];
  document.querySelectorAll('#tabs button').forEach(btn => {
    if (btn.dataset.tab === tab) btn.setAttribute('aria-current','page');else btn.removeAttribute('aria-current');
  });
  byId('screen').replaceChildren();
  if (tab === 'counts') renderCounts();
  if (tab === 'usage') renderUsage();
  if (tab === 'movements') renderMovements();
  if (tab === 'cogs') renderCogs();
  if (tab === 'export' && account.role !== 'staff') renderExport();
}
const counted = (id,counts) => Object.values(counts[id] || {}).some(v => v != null);
function stockProgress(counts = state.counts) {
  const count = catalog.items.filter(item => counted(item.id,counts)).length;
  return {count,total:catalog.items.length,left:catalog.items.length - count};
}
function updateProgress() {
  const {count,total} = stockProgress(currentTake().counts);
  byId('count-progress').textContent = count + ' of ' + total + ' items counted';
  byId('count-bar').style.width = (total ? 100 * count / total : 0) + '%';
}
function normCategory(item) {return item.category || 'Unclassified';}
function productList(items, rowMaker, {uncounted = false} = {}) {
  const region = field('div');
  const search = field('input',{type:'search',placeholder:'Name or item code',value:query});
  const categories = [...new Set(items.map(normCategory))].sort();
  const category = select([['','All categories'],...categories],group, value => {group=value;limit=15; draw();});
  const filters = field('div',{class:'filter'},label('Find an item',search),label('Category',category));
  search.addEventListener('input', () => {query=search.value;limit=15;draw();});
  function draw() {
    const term = query.trim().toLowerCase();
    const matches = items.filter(item => (!group || normCategory(item) === group) && (!uncounted || !counted(item.id,currentTake().counts)) && (item.name + ' ' + item.id).toLowerCase().includes(term));
    const list = field('div',{class:'sheet'});
    for (const item of matches.slice(0,limit)) list.append(rowMaker(item));
    if (!matches.length) list.append(paragraph('No matching items.','empty'));
    region.replaceChildren(paragraph(matches.length + (matches.length === 1 ? ' item' : ' items'),'section-line meta'),list);
    if (matches.length > limit) region.append(button('Show more items',() => {limit+=25;draw();},'section-btn'));
  }
  draw();
  return field('div',{},filters,region);
}
function countRow(item,key) {
  const entries = key === 'counts' ? currentTake().counts : state[key];
  const values = entries[item.id] || {};
  const total = field('span',{class:'amount'});
  const converted = paragraph('');
  const row = field('div',{class:'item'});
  const desc = [item.id,item.spec,money(item.price) + ' / ' + item.unit].filter(Boolean).join(' · ');
  row.append(field('div',{class:'item-head'},field('strong',{},item.name),total),paragraph(desc,'meta'));
  const inputs = field('div',{class:'qty-fields'});
  function refresh() {
    const line = entries[item.id] || {};
    const has = Object.keys(line).length > 0;
    const qty = item.fields.reduce((sum,f) => sum + (line[f.key] ?? 0) * f.factor,0);
    total.textContent = has && item.price != null ? money(qty * item.price) : '—';
    converted.textContent = has ? num(qty) + ' ' + item.unit + ' total' : (key === 'counts' ? 'Not counted' : 'No transfer entered');
  }
  for (const f of item.fields) {
    inputs.append(label(f.label,quantity(item.name + ' · ' + f.label,values[f.key], value => {
      const line = entries[item.id] ??= {};
      setKey(line,f.key,value);
      if (!Object.keys(line).length) delete entries[item.id];
      refresh();
      if (key === 'counts') {
        updateProgress();
        const confirmButton=byId('confirm-take');
        if(confirmButton) confirmButton.disabled=!currentTake().monthEnd || stockProgress(entries).left>0;
      }
      touch();
    })));
  }
  row.append(inputs,converted);
  refresh();
  return row;
}
function takeControls(screen) {
  const day = field('input',{type:'date',min:state.month+'-01',max:state.month+'-'+periodEnd(),required:''});
  day.value = defaultDate();
  day.disabled = !!state.locked || staffReadOnly();
  screen.append(field('div',{class:'inline-form block'},label('Stock take date',day),editButton('Start stock take',() => {
    if (!day.reportValidity()) return;
    const take = {id:crypto.randomUUID(),date:day.value,monthEnd:false,counts:{}};
    state.stockTakes.push(take);
    takeId=take.id; review=false; resetFilters(); touch(); render();
  })));
  if (!state.stockTakes.length) return;
  const list=field('table',{class:'take-list'},field('thead',{},field('tr',{},field('th',{},'Stock take'),field('th',{},'Month End'))));
  const rows=field('tbody');
  for (const t of state.stockTakes) {
    const pick=button(t.date,() => {takeId=t.id;review=false;resetFilters();render();});
    pick.setAttribute('aria-pressed',String(t.id===takeId));
    const radio=field('input',{type:'radio',name:'monthEnd','aria-label':'Month End for '+t.date});
    radio.checked=t.monthEnd; radio.disabled=!!state.locked || staffReadOnly();
    radio.onchange=() => {
      state.stockTakes.forEach(other => {other.monthEnd=other===t;});
      takeId=t.id; syncClosing();touch();render();
    };
    rows.append(field('tr',{},field('td',{},pick),field('td',{},radio)));
  }
  list.append(rows);screen.append(list);
  const t=currentTake();
  if(t) screen.append(field('div',{class:'section-line'},heading(t.date+(t.monthEnd?' · Month End':''),'h3'),
    editButton('Delete take',() => {
      if(!confirm('Delete the stock take for '+t.date+' and its counts?')) return;
      state.stockTakes=state.stockTakes.filter(other=>other!==t);
      takeId=(closingTake() || state.stockTakes[0])?.id;review=false;syncClosing();touch();render();
    })));
}
function renderUsage() {
  const takes=[...state.stockTakes].sort((a,b)=>a.date.localeCompare(b.date));
  const screen=byId('screen');
  if(!takes.length){screen.append(paragraph('Start a dated stock take to review usage.'));return;}
  const items=catalog.items.filter(item=>takes.some(take=>counted(item.id,take.counts)));
  if (!items.length) {
    screen.append(paragraph('Count an item in Stock count to see it here.'));
    return;
  }
  screen.append(productList(items,item=>{
    const row=field('div',{class:'item'},heading(item.name,'h3'),paragraph(item.id+' · '+item.unit,'meta'));
    let prev=null;
    for(const take of takes){
      if (!counted(item.id,take.counts)) continue;
      const entry=take.counts[item.id];
      const qty=item.fields.reduce((sum,f)=>sum+(entry[f.key]??0)*f.factor,0);
      const title=take.date+(take.monthEnd?' · Month End':'');
      row.append(paragraph(title+' · '+(num(qty)+' '+item.unit+' · '+money(qty*item.price)),'section-line'));
      if(prev){
        const received=state.purchases.filter(d=>d.date>prev.date && d.date<=take.date)
          .reduce((sum,d)=>sum+(d.items?.[item.id]??0),0);
        const usage=prev.qty+received-qty;
        row.append(paragraph('Usage from '+prev.date+' to '+take.date+': '+num(prev.qty)+' previous + '+num(received)+' received − '+num(qty)+' current = '+num(usage)+' '+item.unit+' · '+money(usage*item.price)));
      }
      prev={date:take.date,qty};
    }
    return row;
  }));
}
function renderCounts() {
  const screen = byId('screen');
  takeControls(screen);
  if (!currentTake()) {screen.append(paragraph('Start a stock take, then choose the Month End take for COGS.'),field('button',{disabled:''},'Confirm stock count'));return;}
  screen.append(field('div',{class:'summary'},field('div',{class:'split'},field('strong',{id:'count-progress'}),button(review ? 'Return to count' : 'Review count',() => {review = !review;resetFilters();render();})),field('div',{class:'bar'},field('i',{id:'count-bar'}))));
  updateProgress();
  if (review) {
    const {left} = stockProgress(currentTake().counts);
    screen.append(heading(left ? 'Items still to count' : 'Count complete'),paragraph(left ? 'Enter a quantity for each remaining item. Enter 0 when none is on hand.' : 'All catalog items have a recorded quantity.'));
    if (left) screen.append(productList(catalog.items,item => countRow(item,'counts'),{uncounted:true}));
    const actions = field('div',{class:'actions'});
    const lockButton = button(state.locked ? 'Reopen for correction' : 'Confirm stock count',async () => {
      if (state.locked) {
        const reason = window.prompt('Why are you reopening this period?');
        if (!reason || !reason.trim()) return;
        state.correctionReason = reason.trim();
      } else if (!window.confirm('Confirm the count and lock this period for editing?')) return;
      const before = !!state.locked;
      state.locked = !before;
      touch();
      try {await flush();render();} catch (err) {state.locked=before;showNotice(err.message);render();}
    },'primary');
    lockButton.disabled = !state.locked && (!currentTake().monthEnd || left > 0);
    if (!state.locked && !currentTake().monthEnd) screen.append(paragraph('Choose the Month End take to confirm the period.'));
    lockButton.id='confirm-take';
    if (!staffReadOnly()) actions.append(lockButton);
    actions.append(button('View COGS',() => {tab='cogs';resetFilters();render();}));
    screen.append(actions);
  } else screen.append(productList(catalog.items,item => countRow(item,'counts')));
}
const movementTypes = [['purchases','Purchases (DO)'],['transfersIn','Transfer In'],['transfersOut','Transfer Out'],['rawWaste','Raw material wastage'],['completedWaste','Completed waste']];
function periodEnd() {
  const [year,month] = state.month.split('-').map(Number);
  return new Date(Date.UTC(year,month,0)).getUTCDate();
}
function defaultDate() {
  const now = new Date();
  const thisMonth = now.getFullYear() + '-' + String(now.getMonth()+1).padStart(2,'0');
  return state.month + '-' + String(thisMonth === state.month ? now.getDate() : 1).padStart(2,'0');
}
function editButton(text,action) {
  const node = button(text,action);
  node.disabled = !!state.locked || staffReadOnly();
  return node;
}
function renderMovements() {
  const screen = byId('screen');
  if (account.role === 'staff') {
    movement = 'purchases';
    screen.append(heading('Purchases (DO)','h3'));
  } else screen.append(field('div',{class:'mode'},label('Movement type',select(movementTypes,movement,value => {movement=value;resetFilters();render();}))));
  if (movement === 'purchases') renderPurchases(screen);
  else if (movement === 'transfersIn' || movement === 'transfersOut') screen.append(productList(catalog.items,item => countRow(item,movement)));
  else renderWaste(screen);
}
function renderPurchases(screen) {
  const docs = state.purchases;
  const create = editButton('Add delivery order',() => {
    docs.push({date:defaultDate(),soNumber:'',items:{}});
    docIndex = docs.length - 1;
    resetFilters();touch();render();
  });
  create.disabled = !!state.locked || docs.length >= 10;
  const photo = field('input',{type:'file',accept:'image/*',hidden:''});
  photo.addEventListener('change',() => { if (photo.files.length) scanPhoto(photo.files[0]); photo.value=''; });
  const scanBtn = editButton('Scan DO photo',() => photo.click());
  scanBtn.classList.add('primary');
  scanBtn.disabled = !!state.locked || docs.length >= 10;
  const pdf = field('input',{type:'file',accept:'.pdf,application/pdf',hidden:''});
  pdf.addEventListener('change',() => { if (pdf.files.length) scanPhoto(pdf.files[0],true); pdf.value=''; });
  const upload = editButton('Upload DO PDF',() => pdf.click());
  upload.disabled = scanBtn.disabled;
  const pickerLine = field('div',{class:'actionline block'});
  const orderLabel = (d,i) => 'DO ' + (i+1) + ' · ' + (d.soNumber ? 'SO ' + d.soNumber : d.reference || d.date);
  const picker = select(docs.map((d,i) => [i,orderLabel(d,i)]),docIndex,index => {docIndex=Number(index);resetFilters();render();});
  if (docs.length) pickerLine.append(label('Delivery order',picker));
  pickerLine.append(scanBtn,upload,create,photo,pdf); screen.append(pickerLine);
  if (scanResult) renderScanReview(screen);
  if (!docs.length) {screen.append(paragraph('Add a delivery order to record the quantities received.','empty'));return;}
  const doc = docs[docIndex];
  const date = field('input',{type:'date',min:state.month + '-01',max:state.month + '-' + periodEnd(),required:''});
  date.value = doc.date;date.disabled = !!state.locked;
  date.addEventListener('change',() => {
    if (!date.validity.valid) {date.reportValidity();return;}
    doc.date=date.value;touch(); render();
  });
  const so = field('input',{type:'text',value:doc.soNumber || '',placeholder:'Enter SO number',maxlength:128,autocomplete:'off'});
  so.disabled = !!state.locked;
  so.addEventListener('input',() => {
    doc.soNumber = so.value.trim();
    picker.options[docIndex].text = orderLabel(doc,docIndex);
    touch();
  });
  const ref = field('input',{type:'text',value:doc.reference || '',placeholder:'Optional',maxlength:100});
  ref.disabled = !!state.locked;
  ref.addEventListener('input',() => {setKey(doc,'reference',ref.value.trim());picker.options[docIndex].text=orderLabel(doc,docIndex);touch();});
  screen.append(field('div',{class:'twocol block'},label('Date received',date),label('SO number',so),label('DO reference',ref)));
  const valueLabel = field('strong',{class:'amount'});
  const refresh = () => {
    const total = catalog.items.reduce((sum,it) => sum + (doc.items[it.id] || 0) * it.purchasePrice,0);
    valueLabel.textContent = money(total);
  };
  refresh();
  screen.append(field('div',{class:'summary split'},'Order value',valueLabel));
  screen.append(productList(catalog.items,item => {
    const input = quantity('Quantity received for ' + item.name,doc.items[item.id],v => {setKey(doc.items,item.id,v);touch();refresh();});
    return field('div',{class:'item'},field('strong',{},item.name),paragraph(item.id + ' · ' + money(item.purchasePrice) + ' / ' + item.unit,'meta'),field('div',{class:'qty-fields'}, label('Quantity received (' + item.unit + ')',input)));
  }));
  screen.append(editButton('Remove delivery order',() => {
    if (!window.confirm('Remove this delivery order and all its quantities?')) return;
    docs.splice(docIndex,1);docIndex=Math.max(0,docIndex-1);touch();render();
  }));
}
async function readPhoto(file) {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1,1600/Math.max(bitmap.width,bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width*scale);
    canvas.height = Math.round(bitmap.height*scale);
    canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);
    bitmap.close();
    return canvas.toDataURL('image/jpeg',0.8);
  } catch (err) {
    return new Promise((resolve,reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('The photo could not be read.'));
      reader.readAsDataURL(file);
    });
  }
}
async function scanPhoto(file,isPdf=false) {
  const period = state;
  showNotice(isPdf ? 'Reading PDF…' : 'Reading photo…');
  try {
    if (isPdf && (!file.size || file.size > 5*1024*1024)) throw new Error('Choose a PDF up to 5 MB.');
    const image = isPdf ? await new Promise((resolve,reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Could not read this PDF. Choose the file again.'));
      reader.readAsDataURL(file.slice(0,file.size,'application/pdf'));
    }) : await readPhoto(file);
    if (state !== period) return;
    const result = await api('/api/ocr-do','POST',{image,month:state.month});
    if (state !== period) return;
    if (!result.lines?.length) {
      showNotice('No delivery items found. Choose a clearer copy of the delivery order.');
      return;
    }
    for (const line of result.lines) line.suggestedSku = line.sku || null;
    scanResult = result;
    clearNotice();
    resetFilters(); render();
  } catch (err) { showNotice(err.message); }
}
function renderScanReview(screen) {
  const result = scanResult;
  const panel = field('div',{class:'block'});
  panel.append(heading('Check the scanned order','h3'));
  if (result.supplier) panel.append(paragraph('Supplier: ' + result.supplier));
  const inMonth = result.date && result.date.startsWith(state.month);
  const date = field('input',{type:'date',min:state.month+'-01',max:state.month+'-'+periodEnd(),required:''});
  date.value = inMonth ? result.date : defaultDate();
  date.disabled = !!state.locked;
  const so = field('input',{type:'text',value:result.soNumber || '',placeholder:'Enter SO number',maxlength:128,autocomplete:'off'});
  if (result.date && !inMonth) panel.append(paragraph('The photo shows ' + result.date + ', outside ' + state.month + '. The date below is set to this month — change it if the delivery was in ' + state.month + '.'));
  panel.append(field('div',{class:'twocol block'},label('Date received',date),label('SO number',so)));
  const itemOptions = [['','Choose item'],...catalog.items.map(item => [item.id,item.name + ' · ' + item.unit])];
  for (const line of result.lines) {
    const note = paragraph('');
    const itemSelect = select(itemOptions,line.sku || '',value => {line.sku = value || null;line.learned = false;refreshLine();});
    const qty = field('input',{type:'number',min:'0',step:'any',inputmode:'decimal',value:line.quantity ?? ''});
    qty.addEventListener('input',() => {line.quantity = qty.value === '' ? null : qty.valueAsNumber;});
    function refreshLine() {
      const item = catalog.items.find(i => i.id === line.sku);
      const printed = [line.name,line.quantity != null ? num(line.quantity) + ' ' + (line.unit || '') : null,line.unitPrice != null ? '@ ' + money(line.unitPrice) : null].filter(Boolean).join(' · ');
      note.textContent = 'As printed: ' + printed + (item ? ' — Workbook: ' + money(item.purchasePrice) + ' / ' + item.unit + (line.learned ? ' (learned from your earlier correction)' : '') + (line.unitPrice != null && Math.abs(item.purchasePrice - line.unitPrice) > 0.01 ? ' (price differs — check the quantity unit)' : '') : ' — No workbook match; choose the item.');
    }
    refreshLine();
    panel.append(field('div',{class:'item'},field('div',{class:'qty-fields'},label('Workbook item',itemSelect),label('Quantity received',qty)),note));
  }
  panel.append(field('div',{class:'actions'},
    button('Add to new delivery order',() => {
      const items = {};
      for (const line of result.lines) {
        if (!line.sku || line.quantity == null || !(line.quantity > 0)) continue;
        items[line.sku] = (items[line.sku] || 0) + line.quantity;
      }
      if (!Object.keys(items).length) {showNotice('Choose a workbook item and a quantity above zero for at least one line.');return;}
      if (!date.validity.valid) {date.reportValidity();return;}
      const learned = [];
      for (const line of result.lines) {
        if (line.sku && line.name && line.sku !== line.suggestedSku) learned.push({name:line.name,sku:line.sku});
      }
      state.purchases.push({date:date.value,soNumber:so.value.trim(),reference:so.value.trim(),items});
      docIndex = state.purchases.length - 1;
      scanResult = null;
      if (learned.length) api('/api/aliases','POST',{aliases:learned}).catch(() => {});
      resetFilters();touch();render();
    },'primary'),
    button('Discard scan',() => {scanResult = null;render();})));
  screen.append(panel);
}
let wasteDay = 1;
function renderWaste(screen) {
  const day = select(Array.from({length:periodEnd()},(_,i) => [i+1,i+1]),wasteDay,d => {wasteDay=Number(d);render();});
  screen.append(field('div',{class:'narrow block'},label('Day of month',day)));
  const lines = state[movement];
  const wasteItems = catalog[movement];
  screen.append(productList(wasteItems,item => {
    let record = lines.find(r => r.day === wasteDay && String(r.item) === String(item.id));
    const q = quantity(item.name + ' quantity wasted',record?.qty,qty => {
      if (qty == null && record) {lines.splice(lines.indexOf(record),1);record=null;}
      else if (qty != null && record) record.qty = qty;
      else if (qty != null) {record={day:wasteDay,item:item.id,qty};lines.push(record);}
      touch();
    });
    if (item.unavailable || item.price == null) q.disabled = true;
    const row = field('div',{class:'item'},field('strong',{},item.name),paragraph(normCategory(item) + ' · ' + money(item.price) + ' / ' + item.unit,'meta'),field('div',{class:'qty-fields'},label('Quantity wasted (' + item.unit + ')',q)));
    if (item.unavailable || item.price == null) row.append(paragraph(typeof item.unavailable === 'string' ? item.unavailable : 'Unavailable until the workbook price is confirmed.'));
    return row;
  }));
}
function renderCogs() {
  const screen = byId('screen');
  const context = field('div',{class:'twocol sales'});
  const formQuantity = (name,key) => label(name,quantity(name,state[key],value => {setKey(state,key,value);touch();scheduleReport();}));
  context.append(formQuantity('Actual Net Sales (RM)','sales'),formQuantity('Target Net Sales (RM)','target'));
  screen.append(context);
  const openGrid = field('div',{class:'twocol'});
  for (const category of catalog.categories) {
    openGrid.append(label(category,quantity(category + ' opening stock value',state.opening[category],value => {setKey(state.opening,category,value);touch();scheduleReport();})));
  }
  screen.append(fold('Opening stock by category (RM)',openGrid),fold('Expired packaging materials',formQuantity('Expired packaging value (RM)','expiredPackaging')));
  screen.append(field('div',{id:'report',class:'block','aria-live':'polite'},'Calculating report…'));
  scheduleReport(0);
}
function renderExport() {
  const screen = byId('screen');
  const takes = [...state.stockTakes].sort((a,b)=>b.date.localeCompare(a.date));
  const options = takes.map((t,i)=>[t.id,t.date + (t.monthEnd ? ' · Month end' : '') +
    (takes.some(other=>other!==t && other.date===t.date) ? ' · Count '+(i+1) : '')]);
  const picker = select(options,takes[0]?.id);
  const dateField = label('Stock count date',picker);
  const hint = paragraph('No stock counts recorded for this month.');
  const kind = select([['full','Full Excel report'],['count','Stock count only']],'full',update);
  const exportBtn = button('Download Excel',async () => {
    const isCount = kind.value==='count';
    const selected = takes.find(t=>t.id===picker.value);
    const query = periodQuery() + '&' + new URLSearchParams(isCount ? {kind:'count',take:selected.id} : {kind:'full'});
    const filename = [isCount?'Stock count':'Operations COGS',state.outlet,isCount?selected.date:state.month].join(' - ') + '.xlsx';
    kind.disabled=picker.disabled=true;
    exportBtn.disabled=true;
    try {
      await flush();
      const response = await fetch('/api/export' + query,{credentials:'same-origin',cache:'no-store'});
      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || 'Could not export this workbook.');
      }
      const url = URL.createObjectURL(await response.blob());
      const link = field('a',{href:url,download:filename});
      document.body.append(link);link.click();link.remove();
      setTimeout(() => URL.revokeObjectURL(url),60000);
    } catch (err) {showNotice(err.message);} finally {kind.disabled=picker.disabled=false;update();}
  },'primary');
  function update() {
    const count = kind.value==='count';
    dateField.hidden = !count || !takes.length;
    hint.hidden = !count || !!takes.length;
    exportBtn.disabled = count && !takes.length;
  }
  screen.append(field('div',{class:'export-form'},label('Report type',kind),dateField,hint,exportBtn));
  update();
}
let reportTimer;
function scheduleReport(delay=300) {
  clearTimeout(reportTimer);
  const token = ++reportToken;
  reportTimer=setTimeout(async () => {
    if (tab !== 'cogs' || token !== reportToken) return;
    try {
      const result=lastReport || await api('/api/report','POST',{state});
      if (token !== reportToken || !byId('report')) return;
      lastReport=result;
      showReport(result);
    } catch (err) {if (token === reportToken && byId('report')) byId('report').replaceChildren(paragraph(err.message,'message'),button('Retry report',() => scheduleReport(0)));}
  },delay);
}
function showReport(report) {
  const t=report.totals;
  const {left} = stockProgress();
  const hero=field('div',{class:'summary'},heading(state.locked ? 'COGS' : 'Estimated COGS','h3'),field('div',{class:'big'},percent(report.cogsPercent)));
  if (!state.sales) hero.append(paragraph('Enter Actual Net Sales to calculate COGS %.'));
  if (left) hero.append(paragraph(left + (left === 1 ? ' item still to count.' : ' items still to count.')));
  const details=field('dl',{},stat('Opening stock (B/F)',money(t.opening)),stat('+ Purchases (DO)',money(t.purchases)),stat('+ Transfer In',money(t.transferIn)),stat('− Transfer Out',money(t.transferOut)),stat('− Closing stock (EOM)',money(t.closing)),stat('Total usage',money(t.usage)),stat('Wastage',money(t.wastage) + ' · ' + percent(report.wastagePercent)),stat('Completed waste',money(report.completedWaste)),stat('Average daily usage',money(report.averageDailyUsage)),stat('Stock holding (days)',num(report.stockHoldingDays)));
  if (state.sales != null && state.target != null) details.append(stat('Sales vs target',money(state.sales-state.target)),stat('Target achieved',percent(state.target ? state.sales / state.target * 100 : null)));
  const categoryRows = report.categories.map(c => fold(c.category,field('dl',{},stat('Opening stock',money(c.opening)),stat('Purchases',money(c.purchases)),stat('Transfer In',money(c.transferIn)),stat('Transfer Out',money(c.transferOut)),stat('Closing stock',money(c.closing)),stat('Total usage',money(c.usage)),stat('Wastage',money(c.wastage)))));
  byId('report').replaceChildren(details,hero,field('div',{class:'block'},heading('By material category'),...categoryRows));
  if (report.warnings?.length) byId('report').append(fold('Workbook notes',...report.warnings.map(text => paragraph(text))));
}
function showLogin(mode,remoteSetup=false) {
  authMode=mode;
  byId('boot').hidden=true;byId('login').hidden=false;byId('workspace').hidden=true;byId('logout').hidden=true;
  const username=byId('login-form').elements.username;
  username.readOnly=mode==='setup';
  if(username.readOnly) username.value='admin';
  const title=byId('login').querySelector('h1');
  const desc=byId('login').querySelector('p');
  const password=byId('login-form').elements.password;
  const submit=byId('login-form').querySelector('button');
  if (mode === 'setup') {
    title.textContent='Set up Outlet Stock';desc.textContent='Choose a workspace password of at least 12 characters.';
    submit.textContent='Set password and open workspace';password.minLength=12;password.autocomplete='new-password';
  } else {
    title.textContent='Open your stock book';desc.textContent=remoteSetup ? 'Complete initial setup on the server computer before signing in here.' : 'Sign in to count stock and manage outlet records.';
    submit.textContent='Sign in';password.minLength=1;password.autocomplete='current-password';
  }
  const changeFirst = mode==='change-password';
  if(changeFirst){
    title.textContent='Change password';
    desc.textContent='Sign in with your current password to choose a new one.';
    submit.textContent='Continue';
  }
  const toggle=byId('login-password');
  toggle.hidden=remoteSetup || mode==='setup';
  toggle.textContent=changeFirst?'Back to sign in':'Change password';
  submit.disabled=remoteSetup;password.disabled=remoteSetup;
}
byId('login-password').onclick=()=>{
  clearNotice();
  byId('login-form').elements.password.value='';
  showLogin(authMode==='login'?'change-password':'login');
  byId('login-form').elements.username.focus();
};
async function startWorkspace() {
  catalog=await api('/api/catalog');
  if (!catalog.outlets?.length) throw new Error('The workbook contains no selectable outlets.');
  const outlet=byId('outlet');
  outlet.replaceChildren(...catalog.outlets.map(name => new Option(name,name)));
  outlet.value=catalog.defaultOutlet;
  document.querySelector('[data-tab="export"]').hidden=account.role==='staff';
  outlet.disabled=catalog.outlets.length === 1;
  byId('users-btn').hidden=account.role!=='admin';
  byId('password-screen').hidden=true;
  const month=byId('month');month.value=catalog.month || '2026-11';
  byId('login').hidden=true;byId('workspace').hidden=false;byId('boot').hidden=true;byId('logout').hidden=false;
  positionNavigation();
  await loadPeriod(outlet.value,month.value);
}
let account;
async function openAccount() {
  account=await api('/api/session');
  if(!account.authenticated) return showLogin(account.setupRequired && account.canSetup?'setup':'login',account.setupRequired && !account.canSetup);
  if(account.mustChangePassword) return showPassword();
  await startWorkspace();
}
function showPassword() {
  byId('login').hidden=true;byId('workspace').hidden=true;byId('boot').hidden=true;
  byId('users-btn').hidden=true;byId('logout').hidden=false;byId('password-screen').hidden=false;
  byId('cancel-password').hidden=account.mustChangePassword;
  positionNavigation();byId('password-form').elements.current.focus();
}
byId('change-password').onclick=async()=>{try{await flush();clearNotice();showPassword();}catch(err){showNotice(err.message);}};
byId('cancel-password').onclick=()=>{byId('password-form').reset();location.reload();};
byId('password-form').onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget,save=form.querySelector('[type=submit]');
  save.disabled=true;
  try{
    await api('/api/change-password','POST',{currentPassword:form.elements.current.value,newPassword:form.elements.newPassword.value});
    form.reset();location.reload();
  }catch(err){showNotice(err.message);}finally{save.disabled=false;}
};
const usersPanel=byId('users-panel');
const userStatus=byId('user-status');
function clearSecret(){byId('temporary-secret').hidden=true;byId('temporary-secret').querySelector('input').value='';}
function revealSecret(result){
  if(!result.temporaryPassword)return;
  const area=byId('temporary-secret');area.hidden=false;
  area.querySelector('input').value=result.temporaryPassword;
  area.scrollIntoView({block:'nearest'});
}
async function refreshUsers(){
  const {users}=await api('/api/users');
  const list=byId('users-list');list.replaceChildren();
  for(const user of users){
    const row=field('section',{class:'item'},heading(user.username,'h3'),paragraph([roleNames[user.role],user.outlets.join(', '),user.active?'Active':'Inactive',user.mustChangePassword?'Password change required':''].filter(Boolean).join(' · ')));
    if(user.role!=='admin'){
      const perform=async (op,question,body)=>{
        if(!confirm(question+' '+user.username+'?'))return;
        try{
          clearSecret();
          const result=await api('/api/users/'+user.id+(op?'/'+op:''),op?'POST':'DELETE',body);
          userStatus.textContent='Account updated.';
          revealSecret(result);await refreshUsers();
        }catch(err){userStatus.textContent=err.message;}
      };
      row.append(field('div',{class:'actions'},
        button('Reset password',()=>perform('reset-password','Reset password for',{})),
        button(user.active?'Deactivate':'Activate',()=>perform('set-active',user.active?'Deactivate':'Activate',{active:!user.active})),
        button('Delete',()=>perform('', 'Delete account',undefined))));
    }
    list.append(row);
  }
}
const roleNames = {admin:'Administrator', staff:'Staff', supervisor:'Supervisor', area_manager:'Area Manager'};
function updateOutletPicker(form) {
  const picker = form.elements.outlet;
  const multiple = form.elements.role.value === 'area_manager';
  picker.multiple = multiple;
  picker.replaceChildren(...catalog.outlets.map(name => new Option(name,name)));
  if (multiple) picker.selectedIndex = -1;
  byId('assignment-label').textContent = multiple ? 'Assigned outlets (choose one or more)' : 'Assigned outlet';
}
byId('create-user').elements.role.onchange = event => updateOutletPicker(event.target.form);
byId('users-btn').onclick=async()=>{
  const form=byId('create-user');
  try{
    if(menu.open) menu.close();
    await flush();form.reset();updateOutletPicker(form);
    userStatus.textContent='';clearSecret();usersPanel.showModal();await refreshUsers();
  }catch(err){if(usersPanel.open)userStatus.textContent=err.message;else showNotice(err.message);}
};
byId('create-user').onsubmit=async event=>{
  event.preventDefault();const form=event.currentTarget, submit=form.querySelector('button');submit.disabled=true;
  try{
    clearSecret();const result=await api('/api/users','POST',{username:form.elements.username.value,role:form.elements.role.value,outlets:Array.from(form.elements.outlet.selectedOptions,o=>o.value)});
    userStatus.textContent='Account created. Share the temporary password before closing this screen.';
    revealSecret(result);form.reset();updateOutletPicker(form);await refreshUsers();
  }catch(err){userStatus.textContent=err.message;}finally{submit.disabled=false;}
};
byId('close-users').onclick=()=>{clearSecret();usersPanel.close();};
byId('dismiss-secret').onclick=clearSecret;
usersPanel.addEventListener('close',clearSecret);
const mobileWidth = matchMedia('(max-width: 700px)');
const menu = byId('mobile-menu');
const menuToggle = byId('menu-toggle');
function positionNavigation() {
  if (menu.open) menu.close();
  const parent = mobileWidth.matches ? menu : byId('desktop-menu');
  parent.append(byId('tabs'));
  (mobileWidth.matches && !byId('workspace').hidden ? menu : document.querySelector('.mast-inner')).append(byId('account-actions'));
  menuToggle.hidden = !mobileWidth.matches || byId('workspace').hidden;
}
mobileWidth.addEventListener('change',positionNavigation);
menuToggle.addEventListener('click',() => {
  menu.showModal();
  menuToggle.setAttribute('aria-expanded','true');
  menu.querySelector('[aria-current="page"]')?.focus();
});
menu.addEventListener('close',()=>menuToggle.setAttribute('aria-expanded','false'));
byId('menu-close').addEventListener('click',()=>menu.close());
menu.addEventListener('click',event=>{
  if (event.target!==menu) return;
  const bounds=menu.getBoundingClientRect();
  if(event.clientX>bounds.right || event.clientY>bounds.bottom) menu.close();
});
byId('tabs').addEventListener('click',event => {
  const next=event.target.closest('[data-tab]')?.dataset.tab;
  if (!next || !state) return;
  tab=next;review=false;resetFilters();render();
  if(menu.open) menu.close();
});
byId('outlet').addEventListener('change',() => loadPeriod(byId('outlet').value,byId('month').value));
byId('month').addEventListener('change',() => {wasteDay=1;loadPeriod(byId('outlet').value,byId('month').value);});
byId('login-form').addEventListener('submit',async event => {
  event.preventDefault();
  const form=event.currentTarget;
  const submit=form.querySelector('button');submit.disabled=true;
  const changeFirst=authMode==='change-password';
  const toggle=byId('login-password');
  toggle.disabled=true;
  try {
    clearNotice();
    const password=form.elements.password.value;
    await api('/api/' + (changeFirst?'login':authMode),'POST',{username:form.elements.username.value,password});
    form.reset();
    if(changeFirst){
      account=await api('/api/session');
      showPassword();
      const fields=byId('password-form').elements;
      fields.current.value=password;
      fields.newPassword.focus();
    }else await openAccount();
  }catch (err) {showNotice(err.message);}finally{toggle.disabled=false;submit.disabled=false;}
});
byId('logout').addEventListener('click',async () => {
  try {await flush();await api('/api/logout','POST',{});location.reload();}catch(err){showNotice(err.message);}
});
(async () => {
  try {
    await openAccount();
  } catch(err) {byId('boot').textContent='Unable to open workspace.';showNotice(err.message);}
})();
