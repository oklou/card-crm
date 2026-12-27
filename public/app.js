const state = {
  user: null,
  users: [],
  resetPwdUserId: null,
  confirmDeleteUserId: null,
  sseSource: null,
  customers: [],
  tags: [],
  categories: { product: [], contact_type: [] },
  facets: { countries: [], companies: [], websites: [], creators: [], dates: [] },
  activeTag: '',
  filterProduct: '',
  filterContactType: '',
  filterCountry: '',
  filterCompany: '',
  filterWebsite: '',
  filterCreatedBy: '',
  filterCreatedDate: '',
  editingCategoryId: null,
  confirmDeleteCatId: null,
  searchQuery: '',
  batchQueue: [],
  activeBatchIdx: -1,
  telegramStatus: { configured: false, running: false, bot: null },
  threads: [],
  activeChatId: null,
  activeCustomerId: null,
  cameraStream: null,
};

const TAB_TITLES = {
  scan: '扫描录入',
  customers: '客户数据库',
  telegram: 'Telegram 交流',
  settings: '设置与导出',
};

function $(sel) {
  return document.querySelector(sel);
}

function toast(msg, type = 'info') {
  const box = $('#toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

async function api(url, options = {}) {
  const resp = await fetch(url, options);
  const contentType = resp.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await resp.json() : await resp.text();
  if (resp.status === 401 && !url.startsWith('/api/auth/')) {
    showLoginScreen();
  }
  if (!resp.ok) {
    throw new Error(data?.error || `请求失败 (${resp.status})`);
  }
  return data;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Navigation
function switchTab(tab) {
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
  document.querySelectorAll('.nav-item, .m-nav-item').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tab);
  });
  const panel = $(`#tab-${tab}`);
  if (panel) panel.classList.add('active');
  $('#mobile-header-title').textContent = TAB_TITLES[tab] || 'CardCRM';

  if (tab === 'customers') loadCustomers();
  if (tab === 'telegram') loadTelegramThreads();
  if (tab === 'settings') loadSettingsAndMeta();
}

document.querySelectorAll('.nav-item, .m-nav-item').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

// Modal helpers
function openModal(id) {
  $(`#${id}`).classList.remove('hidden');
}

function closeModal(id) {
  $(`#${id}`).classList.add('hidden');
  if (id === 'camera-modal' && state.cameraStream) {
    state.cameraStream.getTracks().forEach((t) => t.stop());
    state.cameraStream = null;
  }
}

document.querySelectorAll('[data-close]').forEach((el) => {
  el.addEventListener('click', () => closeModal(el.dataset.close));
});

// Client-side image compression for mobile camera photos
async function compressImageFile(file, maxDim = 2200) {
  if (!file.type.startsWith('image/')) return file;
  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width, height } = img;
      if (width <= maxDim && height <= maxDim && file.size < 2.5 * 1024 * 1024) {
        resolve(file);
        return;
      }
      if (width > height && width > maxDim) {
        height = Math.round((height * maxDim) / width);
        width = maxDim;
      } else if (height > maxDim) {
        width = Math.round((width * maxDim) / height);
        height = maxDim;
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        (blob) => {
          if (!blob) return resolve(file);
          resolve(new File([blob], file.name || 'card.jpg', { type: 'image/jpeg' }));
        },
        'image/jpeg',
        0.92
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(file);
    };
    img.src = url;
  });
}

async function scanFiles(files) {
  const fileList = Array.from(files).filter((f) => f.type.startsWith('image/'));
  if (!fileList.length) {
    toast('请选择图片文件', 'error');
    return;
  }

  toast(`正在识别 ${fileList.length} 张图片...`);
  const results = [];
  for (const rawFile of fileList) {
    const compressed = await compressImageFile(rawFile);
    const fd = new FormData();
    fd.append('image', compressed);
    try {
      const res = await api('/api/scan', { method: 'POST', body: fd });
      results.push({
        extracted: res.extracted,
        duplicates: res.duplicates || [],
        ocr_engine: res.ocr_engine || 'ocr',
        saved: false,
      });
    } catch (err) {
      toast(`识别失败: ${err.message}`, 'error');
    }
  }

  if (!results.length) return;
  state.batchQueue = results;
  state.activeBatchIdx = 0;
  renderBatchBar();
  populateScanForm(0);
  toast('识别完成，请核对后保存', 'success');
}

function renderBatchBar() {
  const bar = $('#batch-bar');
  const thumbs = $('#batch-thumbs');
  if (state.batchQueue.length <= 1) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  $('#batch-title').textContent = `批量扫描队列 (${state.batchQueue.length} 张)`;
  thumbs.innerHTML = state.batchQueue
    .map(
      (item, idx) => `
      <div class="batch-item ${idx === state.activeBatchIdx ? 'active' : ''}" data-idx="${idx}">
        <img src="${escapeHtml(item.extracted.image_path)}" />
        <div>${item.saved ? '✅ 已保存' : escapeHtml(item.extracted.name || `名片 ${idx + 1}`)}</div>
      </div>`
    )
    .join('');

  thumbs.querySelectorAll('.batch-item').forEach((el) => {
    el.addEventListener('click', () => {
      syncCurrentBatchForm();
      state.activeBatchIdx = Number(el.dataset.idx);
      renderBatchBar();
      populateScanForm(state.activeBatchIdx);
    });
  });
}

function syncCurrentBatchForm() {
  if (state.activeBatchIdx < 0 || !state.batchQueue[state.activeBatchIdx]) return;
  const form = $('#scan-form');
  const fd = new FormData(form);
  const current = state.batchQueue[state.activeBatchIdx].extracted;
  for (const [k, v] of fd.entries()) {
    current[k] = v;
  }
}

function populateScanForm(idx) {
  const item = state.batchQueue[idx];
  if (!item) return;
  const data = item.extracted;
  $('#scan-result-card').classList.remove('hidden');
  $('#scan-preview-img').src = data.image_path || '';
  $('#scan-raw-text').textContent = data.raw_ocr_text || '(未提取到文字)';
  $('#ocr-engine-badge').textContent = item.ocr_engine || 'OCR';

  const dupBox = $('#duplicate-alert');
  if (item.duplicates && item.duplicates.length) {
    const names = item.duplicates.map((d) => `${d.name || '未命名'}(${d.phone || d.email || '#' + d.id})`).join('、');
    dupBox.textContent = `⚠️ 发现可能重复的已有客户：${names}`;
    dupBox.classList.remove('hidden');
  } else {
    dupBox.classList.add('hidden');
  }

  const form = $('#scan-form');
  for (const el of form.elements) {
    if (el.name && Object.prototype.hasOwnProperty.call(data, el.name)) {
      el.value = data[el.name] || '';
    }
  }
  syncComboWidgets(form);
}

$('#camera-input').addEventListener('change', (e) => {
  if (e.target.files.length) scanFiles(e.target.files);
  e.target.value = '';
});

$('#gallery-input').addEventListener('change', (e) => {
  if (e.target.files.length) scanFiles(e.target.files);
  e.target.value = '';
});

// Drag & Drop + Paste
const dropzone = $('#scan-dropzone');
dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('drag-over');
});
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag-over'));
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('drag-over');
  if (e.dataTransfer.files.length) scanFiles(e.dataTransfer.files);
});

window.addEventListener('paste', (e) => {
  if (!$('#tab-scan').classList.contains('active')) return;
  const items = e.clipboardData?.items || [];
  const files = [];
  for (const it of items) {
    if (it.type.startsWith('image/')) {
      const f = it.getAsFile();
      if (f) files.push(f);
    }
  }
  if (files.length) scanFiles(files);
});

// Live Camera
$('#live-camera-btn').addEventListener('click', async () => {
  if (!navigator.mediaDevices?.getUserMedia) {
    toast('当前浏览器不支持实时摄像头取景，请使用「拍照扫描名片」', 'error');
    return;
  }
  try {
    state.cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 } },
      audio: false,
    });
    $('#camera-video').srcObject = state.cameraStream;
    openModal('camera-modal');
  } catch (err) {
    toast(`无法打开摄像头: ${err.message}`, 'error');
  }
});

$('#camera-snap-btn').addEventListener('click', () => {
  const video = $('#camera-video');
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth || 1280;
  canvas.height = video.videoHeight || 720;
  canvas.getContext('2d').drawImage(video, 0, 0);
  canvas.toBlob(
    (blob) => {
      closeModal('camera-modal');
      if (blob) {
        scanFiles([new File([blob], `camera_${Date.now()}.jpg`, { type: 'image/jpeg' })]);
      }
    },
    'image/jpeg',
    0.9
  );
});

$('#scan-reset-btn').addEventListener('click', () => {
  $('#scan-result-card').classList.add('hidden');
  $('#batch-bar').classList.add('hidden');
  state.batchQueue = [];
  state.activeBatchIdx = -1;
});

$('#scan-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = Object.fromEntries(new FormData(e.target).entries());
  payload.source = 'web';
  try {
    const res = await api('/api/customers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.categories) setCategories(res.categories);
    if (state.activeBatchIdx >= 0 && state.batchQueue[state.activeBatchIdx]) {
      state.batchQueue[state.activeBatchIdx].saved = true;
      renderBatchBar();
    }
    toast('已保存到客户数据库', 'success');
    loadMeta();
  } catch (err) {
    toast(err.message, 'error');
  }
});

$('#batch-save-all-btn').addEventListener('click', async () => {
  syncCurrentBatchForm();
  let savedCount = 0;
  for (const item of state.batchQueue) {
    if (item.saved) continue;
    const res = await api('/api/customers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...item.extracted, source: 'web' }),
    });
    if (res.categories) setCategories(res.categories);
    item.saved = true;
    savedCount++;
  }
  renderBatchBar();
  loadMeta();
  toast(`已保存 ${savedCount} 位客户`, 'success');
});

// Category combo widgets & Category Manager
function setCategories(categories) {
  if (!categories) return;
  state.categories = {
    product: categories.product || [],
    contact_type: categories.contact_type || [],
  };
  refreshAllCategorySelects();
  renderCategoryManager();
}

function parseMultiList(val) {
  if (!val) return [];
  const seen = new Set();
  const out = [];
  for (const part of String(val).split(/[,，]/)) {
    const clean = part.trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function renderMultiSelectBox(boxEl) {
  if (!boxEl) return;
  const cat = boxEl.dataset.category;
  const targetName = boxEl.dataset.target;
  const form = boxEl.closest('form');
  const hiddenInput = boxEl.querySelector(`input[name="${targetName}"]`);
  const chipsContainer = boxEl.querySelector('.multi-chips');
  if (!hiddenInput || !chipsContainer) return;

  const selectedList = parseMultiList(hiddenInput.value);
  const selectedSet = new Set(selectedList);
  const optionNames = (state.categories[cat] || []).map((o) => o.name);
  for (const item of selectedList) {
    if (!optionNames.includes(item)) optionNames.push(item);
  }

  const badge = form?.querySelector(`.multi-count-badge[data-count-for="${targetName}"]`);
  if (badge) {
    badge.textContent = selectedList.length ? `已选 ${selectedList.length} 项` : '';
  }

  if (!optionNames.length) {
    chipsContainer.innerHTML = '<span class="muted small">暂无产品分类，请在下方手动输入添加</span>';
  } else {
    chipsContainer.innerHTML = optionNames
      .map((name) => {
        const isSel = selectedSet.has(name);
        return `<button type="button" class="multi-chip ${isSel ? 'selected' : ''}" data-val="${escapeHtml(name)}">${isSel ? '✓ ' : ''}${escapeHtml(name)}</button>`;
      })
      .join('');
    chipsContainer.querySelectorAll('.multi-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const val = chip.dataset.val;
        const cur = new Set(parseMultiList(hiddenInput.value));
        if (cur.has(val)) {
          cur.delete(val);
        } else {
          cur.add(val);
        }
        hiddenInput.value = Array.from(cur).join(', ');
        renderMultiSelectBox(boxEl);
      });
    });
  }
}

document.querySelectorAll('.multi-select-box').forEach((boxEl) => {
  const customInput = boxEl.querySelector('.multi-custom-input');
  const addBtn = boxEl.querySelector('.multi-add-btn');
  const hiddenInput = boxEl.querySelector(`input[name="${boxEl.dataset.target}"]`);

  const addCustom = async () => {
    const raw = (customInput?.value || '').trim();
    if (!raw) return;
    const newItems = parseMultiList(raw);
    const cur = new Set(parseMultiList(hiddenInput.value));
    for (const item of newItems) {
      cur.add(item);
      try {
        const res = await api('/api/categories', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ category: boxEl.dataset.category, name: item }),
        });
        if (res.categories) {
          state.categories = {
            product: res.categories.product || [],
            contact_type: res.categories.contact_type || [],
          };
        }
      } catch {
        // will still be added on customer save
      }
    }
    hiddenInput.value = Array.from(cur).join(', ');
    customInput.value = '';
    refreshAllCategorySelects();
    renderCategoryManager();
    toast('已添加并选中', 'success');
  };

  addBtn?.addEventListener('click', addCustom);
  customInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addCustom();
    }
  });
});

function refreshAllCategorySelects() {
  document.querySelectorAll('.multi-select-box').forEach((boxEl) => {
    renderMultiSelectBox(boxEl);
  });

  document.querySelectorAll('.combo-select').forEach((sel) => {
    const cat = sel.dataset.category;
    const targetName = sel.dataset.target;
    const form = sel.closest('form');
    const input = form?.elements?.[targetName];
    const currentVal = input ? input.value.trim() : '';
    const opts = state.categories[cat] || [];

    const isAdmin = state.user?.role === 'admin';
    sel.innerHTML = [
      '<option value="">-- 请选择 --</option>',
      ...opts.map((o) => `<option value="${escapeHtml(o.name)}">${escapeHtml(o.name)}</option>`),
      ...(isAdmin ? ['<option value="__custom__">+ 手动输入新分类...</option>'] : []),
    ].join('');

    if (currentVal) {
      const exists = opts.some((o) => o.name === currentVal);
      if (exists) {
        sel.value = currentVal;
        input?.classList.add('hidden');
      } else {
        sel.value = '__custom__';
        input?.classList.remove('hidden');
      }
    } else {
      sel.value = '';
      input?.classList.add('hidden');
    }
  });

  const filterProd = $('#filter-product');
  if (filterProd) {
    filterProd.innerHTML = [
      '<option value="">全部需求产品</option>',
      ...state.categories.product.map(
        (o) => `<option value="${escapeHtml(o.name)}">${escapeHtml(o.name)} (${o.count})</option>`
      ),
    ].join('');
    filterProd.value = state.filterProduct;
  }

  const filterCtype = $('#filter-contact-type');
  if (filterCtype) {
    filterCtype.innerHTML = [
      '<option value="">全部联系人类型</option>',
      ...state.categories.contact_type.map(
        (o) => `<option value="${escapeHtml(o.name)}">${escapeHtml(o.name)} (${o.count})</option>`
      ),
    ].join('');
    filterCtype.value = state.filterContactType;
  }
}

function syncComboWidgets(form) {
  form.querySelectorAll('.multi-select-box').forEach((boxEl) => {
    renderMultiSelectBox(boxEl);
  });
  form.querySelectorAll('.combo-select').forEach((sel) => {
    const input = form.elements[sel.dataset.target];
    const cat = sel.dataset.category;
    const val = (input?.value || '').trim();
    const opts = state.categories[cat] || [];
    if (!val) {
      sel.value = '';
      input?.classList.add('hidden');
    } else if (opts.some((o) => o.name === val)) {
      sel.value = val;
      input?.classList.add('hidden');
    } else {
      sel.value = '__custom__';
      input?.classList.remove('hidden');
    }
  });
}

document.querySelectorAll('.combo-select').forEach((sel) => {
  sel.addEventListener('change', () => {
    const form = sel.closest('form');
    const input = form?.elements?.[sel.dataset.target];
    if (!input) return;
    if (sel.value === '__custom__') {
      input.value = '';
      input.classList.remove('hidden');
      input.focus();
    } else {
      input.value = sel.value;
      input.classList.add('hidden');
    }
  });
});

function renderCategoryManager() {
  for (const cat of ['product', 'contact_type']) {
    const box = $(`#cat-list-${cat}`);
    if (!box) continue;
    const items = state.categories[cat] || [];
    if (!items.length) {
      box.innerHTML = '<div class="muted small">暂无分类，请在上方输入框添加</div>';
      continue;
    }
    box.innerHTML = items
      .map((item) => {
        if (state.editingCategoryId === item.id) {
          return `
          <div class="cat-item-row" data-id="${item.id}" data-cat="${cat}">
            <input type="text" class="cat-inline-input" data-id="${item.id}" value="${escapeHtml(item.name)}" />
            <div class="cat-item-actions">
              <button type="button" class="btn btn-sm btn-primary cat-save-btn" data-id="${item.id}" data-old="${escapeHtml(item.name)}">保存</button>
              <button type="button" class="btn btn-sm btn-outline cat-cancel-btn">取消</button>
            </div>
          </div>`;
        }
        const confirmingDel = state.confirmDeleteCatId === item.id;
        return `
        <div class="cat-item-row" data-id="${item.id}" data-cat="${cat}">
          <div>
            <div class="cat-item-name">${escapeHtml(item.name)}</div>
            <div class="cat-item-count">${item.count || 0} 位客户使用</div>
          </div>
          <div class="cat-item-actions">
            ${
              confirmingDel
                ? `<button type="button" class="btn btn-sm btn-danger cat-confirm-del-btn" data-id="${item.id}">确认删除</button>
                   <button type="button" class="btn btn-sm btn-outline cat-cancel-del-btn">取消</button>`
                : `<button type="button" class="btn btn-sm btn-outline cat-edit-btn" data-id="${item.id}">修改</button>
                   <button type="button" class="btn btn-sm btn-outline cat-del-btn" data-id="${item.id}">删除</button>`
            }
          </div>
        </div>`;
      })
      .join('');

    const inlineInput = box.querySelector('.cat-inline-input');
    if (inlineInput) {
      inlineInput.focus();
      inlineInput.setSelectionRange(inlineInput.value.length, inlineInput.value.length);
      inlineInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          box.querySelector('.cat-save-btn')?.click();
        } else if (e.key === 'Escape') {
          state.editingCategoryId = null;
          renderCategoryManager();
        }
      });
    }

    box.querySelectorAll('.cat-edit-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.confirmDeleteCatId = null;
        state.editingCategoryId = Number(btn.dataset.id);
        renderCategoryManager();
      });
    });

    box.querySelectorAll('.cat-cancel-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.editingCategoryId = null;
        renderCategoryManager();
      });
    });

    box.querySelectorAll('.cat-save-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.id);
        const oldName = btn.dataset.old;
        const input = box.querySelector(`.cat-inline-input[data-id="${id}"]`);
        const trimmed = (input?.value || '').trim();
        if (!trimmed) {
          toast('分类名称不能为空', 'error');
          return;
        }
        if (trimmed === oldName) {
          state.editingCategoryId = null;
          renderCategoryManager();
          return;
        }
        try {
          const res = await api(`/api/categories/${id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: trimmed }),
          });
          state.editingCategoryId = null;
          setCategories(res.categories);
          if (state.filterProduct === oldName) state.filterProduct = trimmed;
          if (state.filterContactType === oldName) state.filterContactType = trimmed;
          loadCustomers();
          toast('分类已修改并同步更新客户', 'success');
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });

    box.querySelectorAll('.cat-del-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.editingCategoryId = null;
        state.confirmDeleteCatId = Number(btn.dataset.id);
        renderCategoryManager();
      });
    });

    box.querySelectorAll('.cat-cancel-del-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.confirmDeleteCatId = null;
        renderCategoryManager();
      });
    });

    box.querySelectorAll('.cat-confirm-del-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const res = await api(`/api/categories/${btn.dataset.id}`, { method: 'DELETE' });
          state.confirmDeleteCatId = null;
          setCategories(res.categories);
          toast('已删除分类');
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
  }
}

document.querySelectorAll('.cat-add-form').forEach((form) => {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = form.querySelector('input');
    const name = input.value.trim();
    if (!name) return;
    try {
      const res = await api('/api/categories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: form.dataset.category, name }),
      });
      input.value = '';
      setCategories(res.categories);
      toast('已添加分类', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  });
});

document.querySelectorAll('.open-cat-mgr').forEach((btn) => {
  btn.addEventListener('click', async () => {
    try {
      state.editingCategoryId = null;
      state.confirmDeleteCatId = null;
      const cats = await api('/api/categories');
      setCategories(cats);
      openModal('category-modal');
    } catch (err) {
      toast(`加载分类失败: ${err.message}`, 'error');
    }
  });
});

$('#manage-categories-btn')?.addEventListener('click', async () => {
  try {
    state.editingCategoryId = null;
    state.confirmDeleteCatId = null;
    const cats = await api('/api/categories');
    setCategories(cats);
    openModal('category-modal');
  } catch (err) {
    toast(`加载分类失败: ${err.message}`, 'error');
  }
});

function setFacets(facets) {
  if (!facets) return;
  state.facets = {
    countries: facets.countries || [],
    companies: facets.companies || [],
    websites: facets.websites || [],
    creators: facets.creators || [],
    dates: facets.dates || [],
  };

  const renderFacet = (selId, label, items, currentVal) => {
    const el = $(selId);
    if (!el) return;
    el.innerHTML = [
      `<option value="">${label}</option>`,
      ...items.map(
        (o) => `<option value="${escapeHtml(o.name)}">${escapeHtml(o.name)} (${o.count})</option>`
      ),
    ].join('');
    el.value = currentVal;
  };

  renderFacet('#filter-country', '全部国家', state.facets.countries, state.filterCountry);
  renderFacet('#filter-company', '全部公司', state.facets.companies, state.filterCompany);
  renderFacet('#filter-website', '全部网站', state.facets.websites, state.filterWebsite);
  renderFacet('#filter-created-by', '全部添加人', state.facets.creators, state.filterCreatedBy);
  renderFacet('#filter-created-date', '全部添加日期', state.facets.dates, state.filterCreatedDate);
  updateResetFiltersBtn();
}

function updateResetFiltersBtn() {
  const btn = $('#reset-filters-btn');
  if (!btn) return;
  const hasFilter = Boolean(
    state.searchQuery ||
      state.activeTag ||
      state.filterProduct ||
      state.filterContactType ||
      state.filterCountry ||
      state.filterCompany ||
      state.filterWebsite ||
      state.filterCreatedBy ||
      state.filterCreatedDate
  );
  btn.classList.toggle('hidden', !hasFilter);
}

// Customers list
async function loadCustomers() {
  const params = new URLSearchParams();
  if (state.searchQuery) params.set('q', state.searchQuery);
  if (state.activeTag) params.set('tag', state.activeTag);
  if (state.filterProduct) params.set('needed_product', state.filterProduct);
  if (state.filterContactType) params.set('contact_type', state.filterContactType);
  if (state.filterCountry) params.set('country', state.filterCountry);
  if (state.filterCompany) params.set('company', state.filterCompany);
  if (state.filterWebsite) params.set('website', state.filterWebsite);
  if (state.filterCreatedBy) params.set('created_by', state.filterCreatedBy);
  if (state.filterCreatedDate) params.set('created_date', state.filterCreatedDate);
  const data = await api(`/api/customers?${params.toString()}`);
  state.customers = data.items || [];
  state.tags = data.stats?.tags || [];
  if (data.categories) setCategories(data.categories);
  if (data.facets) setFacets(data.facets);
  updateStatsUI(data.stats);
  renderTagFilters();
  renderCustomers();
}

$('#filter-country')?.addEventListener('change', (e) => {
  state.filterCountry = e.target.value;
  loadCustomers();
});

$('#filter-company')?.addEventListener('change', (e) => {
  state.filterCompany = e.target.value;
  loadCustomers();
});

$('#filter-website')?.addEventListener('change', (e) => {
  state.filterWebsite = e.target.value;
  loadCustomers();
});

$('#filter-product')?.addEventListener('change', (e) => {
  state.filterProduct = e.target.value;
  loadCustomers();
});

$('#filter-contact-type')?.addEventListener('change', (e) => {
  state.filterContactType = e.target.value;
  loadCustomers();
});

$('#filter-created-by')?.addEventListener('change', (e) => {
  state.filterCreatedBy = e.target.value;
  loadCustomers();
});

$('#filter-created-date')?.addEventListener('change', (e) => {
  state.filterCreatedDate = e.target.value;
  loadCustomers();
});

$('#reset-filters-btn')?.addEventListener('click', () => {
  state.searchQuery = '';
  state.activeTag = '';
  state.filterProduct = '';
  state.filterContactType = '';
  state.filterCountry = '';
  state.filterCompany = '';
  state.filterWebsite = '';
  state.filterCreatedBy = '';
  state.filterCreatedDate = '';
  const searchEl = $('#search-input');
  if (searchEl) searchEl.value = '';
  loadCustomers();
});

function renderTagFilters() {
  const box = $('#tag-filters');
  const chips = [
    `<button class="tag-chip ${state.activeTag === '' ? 'active' : ''}" data-tag="">全部</button>`,
    ...state.tags.map(
      (t) => `<button class="tag-chip ${state.activeTag === t ? 'active' : ''}" data-tag="${escapeHtml(t)}">${escapeHtml(t)}</button>`
    ),
  ];
  box.innerHTML = chips.join('');
  box.querySelectorAll('.tag-chip').forEach((c) => {
    c.addEventListener('click', () => {
      state.activeTag = c.dataset.tag;
      loadCustomers();
    });
  });
}

function renderCustomers() {
  const box = $('#customer-list');
  $('#customers-summary').textContent = `共 ${state.customers.length} 位客户`;
  if (!state.customers.length) {
    box.innerHTML = '<div class="card empty-state">暂无匹配客户，快去扫描一张名片吧！</div>';
    return;
  }

  box.innerHTML = state.customers
    .map((c) => {
      const initial = (c.name || c.company || '?').trim().slice(0, 1).toUpperCase();
      const tags = (c.tags || '')
        .split(/[,，]/)
        .map((t) => t.trim())
        .filter(Boolean);
      const products = (c.needed_product || '')
        .split(/[,，]/)
        .map((p) => p.trim())
        .filter(Boolean);
      const tgHandle = c.telegram_username ? `@${c.telegram_username.replace(/^@+/, '')}` : '';
      const waDigits = (c.whatsapp || '').replace(/[^\d]/g, '');
      return `
      <div class="customer-card" data-id="${c.id}">
        <div class="cust-top">
          <div class="avatar">${escapeHtml(initial)}</div>
          <div style="min-width:0;">
            <div class="cust-name">${escapeHtml(c.name || '未命名客户')}</div>
            <div class="cust-sub">${escapeHtml([c.title, c.company].filter(Boolean).join(' · ') || '未填写公司/职位')}</div>
          </div>
          ${c.image_path ? `<img class="cust-thumb edit-cust-btn" data-id="${c.id}" style="cursor:pointer;" title="点击查看/下载名片照片" src="${escapeHtml(c.image_path)}" alt="名片" />` : ''}
        </div>
        <div class="cust-info">
          ${c.phone ? `<div>📞 ${escapeHtml(c.phone)}</div>` : ''}
          ${c.email ? `<div>✉️ ${escapeHtml(c.email)}</div>` : ''}
          ${c.website ? `<div>🌐 <a href="${escapeHtml(/^https?:\/\//i.test(c.website) ? c.website : 'https://' + c.website)}" target="_blank" rel="noopener">${escapeHtml(c.website)}</a></div>` : ''}
          ${c.wechat ? `<div>💬 微信: ${escapeHtml(c.wechat)}</div>` : ''}
          ${c.whatsapp ? `<div>📱 WhatsApp: ${escapeHtml(c.whatsapp)}</div>` : ''}
          ${c.social_media ? `<div>🔗 社交: ${/^https?:\/\//i.test(c.social_media) ? `<a href="${escapeHtml(c.social_media.split(/[,，\s]+/)[0])}" target="_blank" rel="noopener">${escapeHtml(c.social_media)}</a>` : escapeHtml(c.social_media)}</div>` : ''}
          ${tgHandle ? `<div>✈️ TG: ${escapeHtml(tgHandle)}</div>` : ''}
          ${c.address ? `<div>📍 ${escapeHtml(c.address)}</div>` : ''}
        </div>
        <div class="cust-tags">
          ${c.country ? `<span class="mini-tag" style="background:#dcfce7;color:#166534;">🌍 ${escapeHtml(c.country)}</span>` : ''}
          ${products.map((p) => `<span class="mini-tag product">📦 ${escapeHtml(p)}</span>`).join('')}
          ${c.contact_type ? `<span class="mini-tag ctype">🪪 ${escapeHtml(c.contact_type)}</span>` : ''}
          ${c.created_by ? `<span class="mini-tag">👤 ${escapeHtml(c.created_by)}</span>` : ''}
          ${c.created_at ? `<span class="mini-tag">📅 ${escapeHtml(String(c.created_at).slice(0, 10))}</span>` : ''}
          ${c.telegram_chat_id ? `<span class="mini-tag tg">Bot 已绑定</span>` : ''}
          ${tags.map((t) => `<span class="mini-tag">${escapeHtml(t)}</span>`).join('')}
        </div>
        <div class="cust-notes-box" data-notes-id="${c.id}">
          <div class="cust-notes-header">
            <strong>📝 客户备注</strong>
            <button type="button" class="link-btn quick-note-edit-btn" data-id="${c.id}">编辑备注</button>
          </div>
          <div class="cust-notes-text" id="cust-notes-text-${c.id}">${c.notes ? escapeHtml(c.notes) : '<span class="muted">暂无备注（可在 Telegram 识别后发送补充，或点击右上角手动添加）</span>'}</div>
          <div class="cust-notes-inline hidden" id="cust-notes-inline-${c.id}">
            <textarea rows="2" id="cust-notes-input-${c.id}" placeholder="输入客户备注信息...">${escapeHtml(c.notes || '')}</textarea>
            <div class="cust-notes-inline-actions">
              <button type="button" class="btn btn-sm btn-outline quick-note-cancel-btn" data-id="${c.id}">取消</button>
              <button type="button" class="btn btn-sm btn-primary quick-note-save-btn" data-id="${c.id}">保存备注</button>
            </div>
          </div>
        </div>
        <div class="cust-actions">
          ${c.phone ? `<a class="btn btn-sm btn-outline" href="tel:${escapeHtml(c.phone.split('/')[0].trim())}">📞 拨号</a>` : ''}
          ${waDigits ? `<a class="btn btn-sm btn-outline" href="https://wa.me/${escapeHtml(waDigits)}" target="_blank" rel="noopener">📱 WhatsApp</a>` : ''}
          ${tgHandle ? `<a class="btn btn-sm btn-outline" href="https://t.me/${escapeHtml(c.telegram_username.replace(/^@+/, ''))}" target="_blank" rel="noopener">✈️ Telegram</a>` : ''}
          ${c.telegram_chat_id ? `<button class="btn btn-sm btn-outline open-tg-chat-btn" data-chat="${escapeHtml(c.telegram_chat_id)}" data-id="${c.id}">💬 Bot消息</button>` : ''}
          <button class="btn btn-sm btn-primary edit-cust-btn" data-id="${c.id}">详情/编辑</button>
        </div>
      </div>`;
    })
    .join('');

  box.querySelectorAll('.edit-cust-btn').forEach((btn) => {
    btn.addEventListener('click', () => openCustomerModal(Number(btn.dataset.id)));
  });
  box.querySelectorAll('.open-tg-chat-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeChatId = btn.dataset.chat;
      state.activeCustomerId = Number(btn.dataset.id);
      switchTab('telegram');
    });
  });

  box.querySelectorAll('.quick-note-edit-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.id;
      $(`#cust-notes-text-${id}`).classList.add('hidden');
      $(`#cust-notes-inline-${id}`).classList.remove('hidden');
      $(`#cust-notes-input-${id}`).focus();
    });
  });

  box.querySelectorAll('.quick-note-cancel-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.id;
      $(`#cust-notes-inline-${id}`).classList.add('hidden');
      $(`#cust-notes-text-${id}`).classList.remove('hidden');
    });
  });

  box.querySelectorAll('.quick-note-save-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.id;
      const notes = $(`#cust-notes-input-${id}`).value.trim();
      try {
        await api(`/api/customers/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ notes }),
        });
        toast('客户备注已保存', 'success');
        loadCustomers();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
}

let searchTimer = null;
$('#search-input').addEventListener('input', (e) => {
  state.searchQuery = e.target.value.trim();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(loadCustomers, 220);
});

$('#new-customer-btn').addEventListener('click', () => openCustomerModal(null));

async function openCustomerModal(id) {
  const form = $('#customer-edit-form');
  form.reset();
  const delBtn = $('#cust-delete-btn');
  const imgWrap = $('#cust-modal-image-wrap');
  const tgBox = $('#cust-tg-actions');

  if (!id) {
    $('#cust-modal-title').textContent = '新建客户';
    form.elements.id.value = '';
    if (form.elements.needed_product) form.elements.needed_product.value = '';
    if (form.elements.contact_type) form.elements.contact_type.value = '';
    delBtn.classList.add('hidden');
    imgWrap.classList.add('hidden');
    tgBox.innerHTML = '';
    syncComboWidgets(form);
    openModal('customer-modal');
    return;
  }

  const data = await api(`/api/customers/${id}`);
  const c = data.item;
  $('#cust-modal-title').textContent = `客户详情 #${c.id}`;
  for (const el of form.elements) {
    if (el.name && Object.prototype.hasOwnProperty.call(c, el.name)) {
      el.value = c[el.name] || '';
    }
  }
  syncComboWidgets(form);
  delBtn.classList.remove('hidden');

  if (c.image_path) {
    $('#cust-modal-img').src = c.image_path;
    const dl = $('#cust-modal-download-img');
    if (dl) {
      dl.href = c.image_path;
      const ext = c.image_path.includes('.') ? c.image_path.slice(c.image_path.lastIndexOf('.')) : '.jpg';
      dl.download = `${c.name || c.company || 'card_' + c.id}${ext}`;
    }
    imgWrap.classList.remove('hidden');
  } else {
    imgWrap.classList.add('hidden');
  }

  const botUsername = state.telegramStatus?.bot?.username;
  const bindLink = botUsername ? `https://t.me/${botUsername}?start=cust_${c.id}` : '';
  tgBox.innerHTML = `
    <strong>✈️ Telegram 联动操作</strong>
    <div class="btn-group" style="flex-wrap:wrap;">
      ${c.telegram_username ? `<a class="btn btn-sm btn-outline" href="https://t.me/${escapeHtml(c.telegram_username.replace(/^@+/, ''))}" target="_blank">打开 @${escapeHtml(c.telegram_username)}</a>` : ''}
      <button type="button" class="btn btn-sm btn-outline" id="modal-share-tg-btn">📤 发送此名片到 Telegram</button>
      ${c.telegram_chat_id ? `<button type="button" class="btn btn-sm btn-primary" id="modal-msg-tg-btn">💬 发 Bot 消息</button>` : ''}
      ${bindLink ? `<button type="button" class="btn btn-sm btn-outline" id="modal-copy-bind-btn">🔗 复制客户绑定链接</button>` : ''}
    </div>
    ${!c.telegram_chat_id && bindLink ? `<div class="muted small">提示：把绑定链接发给客户点击一次，即可在网页端直接用 Bot 与其双向收发消息。</div>` : ''}
  `;

  $('#modal-share-tg-btn')?.addEventListener('click', async () => {
    try {
      await api('/api/telegram/share-card', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customerId: c.id }),
      });
      toast('已分享名片到 Telegram', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  $('#modal-msg-tg-btn')?.addEventListener('click', () => {
    closeModal('customer-modal');
    state.activeChatId = c.telegram_chat_id;
    state.activeCustomerId = c.id;
    switchTab('telegram');
  });

  $('#modal-copy-bind-btn')?.addEventListener('click', async () => {
    await navigator.clipboard.writeText(bindLink);
    toast('已复制客户绑定链接', 'success');
  });

  openModal('customer-modal');
}

$('#customer-edit-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = Object.fromEntries(new FormData(e.target).entries());
  const id = payload.id;
  delete payload.id;
  try {
    if (id) {
      const res = await api(`/api/customers/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.categories) setCategories(res.categories);
      toast('客户资料已更新', 'success');
    } else {
      const res = await api('/api/customers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, source: 'manual' }),
      });
      if (res.categories) setCategories(res.categories);
      toast('客户已创建', 'success');
    }
    closeModal('customer-modal');
    loadCustomers();
    loadMeta();
  } catch (err) {
    toast(err.message, 'error');
  }
});

$('#cust-delete-btn').addEventListener('click', async () => {
  const id = $('#customer-edit-form').elements.id.value;
  if (!id || !confirm('确定删除该客户吗？')) return;
  try {
    await api(`/api/customers/${id}`, { method: 'DELETE' });
    closeModal('customer-modal');
    loadCustomers();
    loadMeta();
    toast('已删除客户');
  } catch (err) {
    toast(err.message, 'error');
  }
});

// Excel & Bundle Export
function buildExportQuery(filtered = false) {
  const params = new URLSearchParams();
  if (filtered) {
    if (state.searchQuery) params.set('q', state.searchQuery);
    if (state.activeTag) params.set('tag', state.activeTag);
    if (state.filterProduct) params.set('needed_product', state.filterProduct);
    if (state.filterContactType) params.set('contact_type', state.filterContactType);
    if (state.filterCountry) params.set('country', state.filterCountry);
    if (state.filterCompany) params.set('company', state.filterCompany);
    if (state.filterWebsite) params.set('website', state.filterWebsite);
    if (state.filterCreatedBy) params.set('created_by', state.filterCreatedBy);
    if (state.filterCreatedDate) params.set('created_date', state.filterCreatedDate);
  }
  return params.toString();
}

function triggerExcelExport(filtered = false) {
  const qs = buildExportQuery(filtered);
  window.location.href = `/api/export/excel${qs ? '?' + qs : ''}`;
}

function triggerBundleExport(filtered = false) {
  const qs = buildExportQuery(filtered);
  window.location.href = `/api/export/bundle${qs ? '?' + qs : ''}`;
}

$('#sidebar-export-btn').addEventListener('click', () => triggerExcelExport(false));
$('#mobile-export-btn').addEventListener('click', () => triggerExcelExport(false));
$('#cust-export-btn').addEventListener('click', () => triggerExcelExport(true));
$('#cust-export-bundle-btn')?.addEventListener('click', () => triggerBundleExport(true));
$('#settings-export-all').addEventListener('click', () => triggerExcelExport(false));
$('#settings-export-filtered').addEventListener('click', () => triggerExcelExport(true));
$('#settings-export-bundle')?.addEventListener('click', () => triggerBundleExport(false));

$('#export-backup-btn')?.addEventListener('click', () => {
  window.location.href = '/api/backup/export';
});

function openCsvImportModal() {
  const form = $('#csv-import-form');
  form.reset();
  if (form.elements.needed_product) form.elements.needed_product.value = '';
  if (form.elements.contact_type) form.elements.contact_type.value = '';
  $('#csv-import-result').classList.add('hidden');
  syncComboWidgets(form);
  openModal('csv-import-modal');
}

$('#cust-import-csv-btn')?.addEventListener('click', openCsvImportModal);
$('#settings-import-csv-btn')?.addEventListener('click', openCsvImportModal);

async function readCsvFileText(file) {
  const buf = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('gb18030').decode(buf);
  }
}

$('#csv-import-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fileInput = $('#csv-file-input');
  const file = fileInput?.files?.[0];
  if (!file) {
    toast('请选择要导入的 CSV 文件', 'error');
    return;
  }
  const btn = $('#csv-import-submit-btn');
  const resBox = $('#csv-import-result');
  resBox.classList.add('hidden');
  btn.disabled = true;
  btn.textContent = '导入中...';

  try {
    const csvText = await readCsvFileText(file);
    const form = e.target;
    const payload = {
      csvText,
      needed_product: form.elements.needed_product?.value || '',
      contact_type: form.elements.contact_type?.value || '',
      skipDuplicates: Boolean(form.elements.skipDuplicates?.checked),
    };
    const res = await api('/api/customers/import-csv', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.categories) setCategories(res.categories);
    if (res.facets) setFacets(res.facets);
    if (res.stats) updateStatsUI(res.stats);
    resBox.textContent = `✅ 导入完成：共读取 ${res.total} 行，成功新增 ${res.insertedCount} 条，跳过重复 ${res.skippedCount} 条。`;
    resBox.classList.remove('hidden');
    toast(`成功导入 ${res.insertedCount} 位客户`, 'success');
    loadCustomers();
    loadMeta();
  } catch (err) {
    toast(`CSV 导入失败: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '开始导入';
  }
});

$('#import-backup-input')?.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    toast('正在导入备份并还原数据库...');
    const text = await file.text();
    const bundle = JSON.parse(text);
    const res = await api('/api/backup/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bundle),
    });
    if (res.categories) setCategories(res.categories);
    if (res.facets) setFacets(res.facets);
    if (res.stats) updateStatsUI(res.stats);
    if (res.telegram) updateTelegramStatusUI(res.telegram);
    await loadCustomers();
    await loadSettingsAndMeta();
    toast(`还原成功：共恢复 ${res.summary?.customers ?? 0} 位客户`, 'success');
  } catch (err) {
    toast(`导入失败: ${err.message}`, 'error');
  }
});

// Telegram tab
async function loadTelegramThreads() {
  const [status, threadData] = await Promise.all([
    api('/api/telegram/status'),
    api('/api/telegram/threads'),
  ]);
  updateTelegramStatusUI(status);
  state.threads = threadData.threads || [];
  renderThreads();
  if (state.activeChatId) {
    loadChatMessages(state.activeChatId);
  } else if (state.threads.length) {
    state.activeChatId = state.threads[0].chat_id;
    state.activeCustomerId = state.threads[0].customer_id;
    renderThreads();
    loadChatMessages(state.activeChatId);
  }
}

function renderThreads() {
  const box = $('#tg-threads');
  if (!state.threads.length) {
    box.innerHTML =
      '<div class="empty-state">暂无 Telegram 对话记录。<br/>配置 Bot Token 后，给 Bot 发消息或名片照片即可在此实时收发。</div>';
    return;
  }
  box.innerHTML = state.threads
    .map((t) => {
      const title = t.customer_name || t.sender_name || (t.username ? `@${t.username}` : t.chat_id);
      return `
      <div class="thread-item ${t.chat_id === state.activeChatId ? 'active' : ''}" data-chat="${escapeHtml(t.chat_id)}" data-cust="${t.customer_id || ''}">
        <div class="thread-top">
          <span>${escapeHtml(title)}</span>
          <span class="muted small">${t.message_count}</span>
        </div>
        <div class="thread-preview">${escapeHtml(t.last_message || '')}</div>
      </div>`;
    })
    .join('');

  box.querySelectorAll('.thread-item').forEach((el) => {
    el.addEventListener('click', () => {
      state.activeChatId = el.dataset.chat;
      state.activeCustomerId = el.dataset.cust ? Number(el.dataset.cust) : null;
      renderThreads();
      loadChatMessages(state.activeChatId);
    });
  });
}

async function loadChatMessages(chatId) {
  const data = await api(`/api/telegram/messages?chatId=${encodeURIComponent(chatId)}`);
  const msgs = data.messages || [];
  const thread = state.threads.find((t) => t.chat_id === chatId);
  const title = thread?.customer_name || thread?.sender_name || `Chat ${chatId}`;
  $('#tg-active-title').textContent = title;
  $('#tg-active-sub').textContent = `Chat ID: ${chatId}${thread?.username ? ` · @${thread.username}` : ''}`;

  const headerBtns = $('#tg-header-btns');
  if (thread?.customer_id) {
    headerBtns.innerHTML = `<button class="btn btn-sm btn-outline" id="tg-view-cust-btn">查看客户资料</button>`;
    $('#tg-view-cust-btn').addEventListener('click', () => openCustomerModal(thread.customer_id));
  } else {
    headerBtns.innerHTML = `<button class="btn btn-sm btn-outline" id="tg-bind-new-btn">+ 存为新客户</button>`;
    $('#tg-bind-new-btn').addEventListener('click', async () => {
      const created = await api('/api/customers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: thread?.sender_name || '',
          telegram_username: thread?.username || '',
          telegram_chat_id: chatId,
          source: 'telegram',
        }),
      });
      toast('已创建客户并绑定 Chat ID', 'success');
      loadTelegramThreads();
      openCustomerModal(created.item.id);
    });
  }

  const msgBox = $('#tg-messages');
  if (!msgs.length) {
    msgBox.innerHTML = '<div class="empty-state">暂无消息</div>';
  } else {
    msgBox.innerHTML = msgs
      .map(
        (m) => `
      <div class="msg-bubble ${m.direction}">
        ${m.media_path ? `<img class="msg-photo" src="${escapeHtml(m.media_path)}" alt="图片" />` : ''}
        <div>${escapeHtml(m.content)}</div>
        <div class="msg-meta">${escapeHtml(m.created_at || '')}</div>
      </div>`
      )
      .join('');
    msgBox.scrollTop = msgBox.scrollHeight;
  }

  $('#tg-reply-input').disabled = false;
  $('#tg-reply-btn').disabled = false;
}

$('#tg-compose-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#tg-reply-input');
  const text = input.value.trim();
  if (!text || !state.activeChatId) return;
  try {
    await api('/api/telegram/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chatId: state.activeChatId,
        customerId: state.activeCustomerId,
        text,
      }),
    });
    input.value = '';
    loadChatMessages(state.activeChatId);
  } catch (err) {
    toast(err.message, 'error');
  }
});

$('#tg-refresh-btn').addEventListener('click', loadTelegramThreads);

$('#tg-new-msg-btn').addEventListener('click', async () => {
  const data = await api('/api/customers?limit=200');
  const select = $('#tg-modal-customer');
  select.innerHTML = '<option value="">不关联</option>';
  for (const c of data.items || []) {
    const opt = document.createElement('option');
    opt.value = c.id;
    opt.textContent = `${c.name || '未命名'}${c.company ? ' - ' + c.company : ''}${c.telegram_chat_id ? ' (已绑定)' : ''}`;
    opt.dataset.chatId = c.telegram_chat_id || '';
    select.appendChild(opt);
  }
  select.onchange = () => {
    const sel = select.selectedOptions[0];
    if (sel?.dataset?.chatId) $('#tg-modal-chatid').value = sel.dataset.chatId;
  };
  openModal('tg-send-modal');
});

$('#tg-send-modal-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = Object.fromEntries(new FormData(e.target).entries());
  try {
    await api('/api/telegram/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(fd),
    });
    closeModal('tg-send-modal');
    e.target.reset();
    toast('Telegram 消息已发送', 'success');
    loadTelegramThreads();
  } catch (err) {
    toast(err.message, 'error');
  }
});

// Settings & Meta
function updateStatsUI(stats) {
  if (!stats) return;
  $('#nav-cust-count').textContent = stats.totalCustomers ?? 0;
  $('#stat-today').textContent = stats.recentToday ?? 0;
  $('#stat-tg').textContent = stats.tgConnected ?? 0;
}

function updateTelegramStatusUI(tg) {
  if (!tg) return;
  state.telegramStatus = tg;
  const pill = $('#header-tg-pill');
  const dot = $('#nav-tg-dot');
  const statusText = $('#tg-status-text');
  if (tg.running && tg.bot) {
    pill.textContent = `@${tg.bot.username}`;
    pill.classList.add('online');
    dot.classList.add('online');
    statusText.textContent = `已连接：@${tg.bot.username} (${tg.bot.first_name})`;
  } else {
    pill.textContent = tg.configured ? 'TG 离线' : 'TG 未配置';
    pill.classList.remove('online');
    dot.classList.remove('online');
    statusText.textContent = tg.lastError ? `连接异常：${tg.lastError}` : '尚未启动 Telegram Bot（请在「设置」中填写 Bot Token）';
  }
}

async function loadMeta() {
  try {
    const meta = await api('/api/meta');
    updateStatsUI(meta.stats);
    if (meta.categories) setCategories(meta.categories);
    if (meta.facets) setFacets(meta.facets);
    updateTelegramStatusUI(meta.telegram);
    $('#vision-status-label').textContent = meta.visionReady ? '✅ 已就绪' : '⚠️ 未编译';
    const lanBox = $('#lan-urls-box');
    const urls = meta.lanUrls?.length ? meta.lanUrls : [window.location.origin];
    lanBox.innerHTML = urls
      .map(
        (u) => `
      <div class="lan-url-pill">
        <a href="${escapeHtml(u)}" target="_blank">${escapeHtml(u)}</a>
        <button type="button" class="btn btn-sm btn-outline copy-url-btn" data-url="${escapeHtml(u)}">复制</button>
      </div>`
      )
      .join('');
    lanBox.querySelectorAll('.copy-url-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await navigator.clipboard.writeText(btn.dataset.url);
        toast('已复制访问地址', 'success');
      });
    });
  } catch {
    // ignore transient error
  }
}

async function loadSettingsAndMeta() {
  await loadMeta();
  if (state.user?.role === 'admin') {
    await Promise.all([loadAdminSettings(), loadUsers()]);
  }
}

function updateAIProviderPlaceholders(provider) {
  const form = $('#settings-form');
  if (!form) return;
  const modelInput = form.elements.ai_model;
  const baseUrlInput = form.elements.ai_base_url;
  const defaults = {
    deepseek: { model: '默认: deepseek-chat', baseUrl: '默认: https://api.deepseek.com/v1' },
    gemini: { model: '默认: gemini-2.5-flash', baseUrl: '默认: https://generativelanguage.googleapis.com' },
    openai: { model: '默认: gpt-4o-mini', baseUrl: '默认: https://api.openai.com/v1' },
    none: { model: 'deepseek-chat / gemini-2.5-flash / gpt-4o-mini', baseUrl: '默认官方接口' },
  };
  const hint = defaults[provider] || defaults.none;
  if (modelInput) modelInput.placeholder = hint.model;
  if (baseUrlInput) baseUrlInput.placeholder = hint.baseUrl;
}

function updateWebhookPreview() {
  const form = $('#settings-form');
  if (!form) return;
  const endpoint = `${window.location.origin}/api/webhook/contacts`;
  const urlInput = $('#webhook-url-input');
  if (urlInput) urlInput.value = endpoint;

  const token = form.elements.webhook_token?.value || '<YOUR_WEBHOOK_TOKEN>';
  const curlPre = $('#webhook-curl-preview');
  if (curlPre) {
    curlPre.textContent = `curl -X POST "${endpoint}" \\\n  -H "Content-Type: application/json" \\\n  -H "X-Webhook-Token: ${token}" \\\n  -d '{"name":"John Smith","company":"Gulf Pipe Co.","title":"Procurement Manager","phone":"+971 50 123 4567","email":"john@gulfpipe.ae","website":"https://gulfpipe.ae","needed_product":["IPS GAS"],"contact_type":"ZEP客户","notes":"来自外部开发工具"}'`;
  }
}

async function loadAdminSettings() {
  const s = await api('/api/settings');
  const form = $('#settings-form');
  for (const el of form.elements) {
    if (el.name && Object.prototype.hasOwnProperty.call(s, el.name)) {
      el.value = s[el.name] || '';
    }
  }
  updateAIProviderPlaceholders(form.elements.ai_provider?.value || 'none');
  updateWebhookPreview();
}

async function loadUsers() {
  if (state.user?.role !== 'admin') return;
  const data = await api('/api/users');
  state.users = data.users || [];
  renderUsers();
}

function renderUsers() {
  const box = $('#users-list');
  if (!box) return;
  if (!state.users.length) {
    box.innerHTML = '<div class="muted small">暂无账户</div>';
    return;
  }

  box.innerHTML = state.users
    .map((u) => {
      const isSelf = state.user && u.id === state.user.id;
      const roleLabel = u.role === 'admin' ? '管理员' : '销售人员';
      const statusBadge = u.active
        ? '<span class="mini-tag tg">启用中</span>'
        : '<span class="mini-tag" style="background:#fee2e2;color:#991b1b;">已停用</span>';
      const resetting = state.resetPwdUserId === u.id;
      const confirmingDel = state.confirmDeleteUserId === u.id;

      return `
      <div class="user-row" data-id="${u.id}">
        <div class="user-row-top">
          <div>
            <strong>${escapeHtml(u.name || u.email)}</strong>
            <span class="muted small">(${escapeHtml(u.email)})</span>
          </div>
          <div class="cust-tags">
            <span class="mini-tag ${u.role === 'admin' ? 'product' : ''}">${roleLabel}</span>
            ${statusBadge}
          </div>
        </div>
        <div class="user-row-meta">
          最近登录：${u.last_login_at ? escapeHtml(u.last_login_at) : '从未登录'}
        </div>
        ${
          resetting
            ? `<div class="user-inline-reset">
                 <input type="password" class="user-pwd-input" data-id="${u.id}" placeholder="输入新密码（至少 6 位）" minlength="6" />
                 <button type="button" class="btn btn-sm btn-primary user-save-pwd-btn" data-id="${u.id}">保存密码</button>
                 <button type="button" class="btn btn-sm btn-outline user-cancel-pwd-btn">取消</button>
               </div>`
            : `<div class="user-row-actions">
                 <button type="button" class="btn btn-sm btn-outline user-reset-pwd-btn" data-id="${u.id}">重置密码</button>
                 ${
                   !isSelf
                     ? `<button type="button" class="btn btn-sm btn-outline user-toggle-active-btn" data-id="${u.id}" data-active="${u.active ? '1' : '0'}">${u.active ? '停用' : '启用'}</button>
                        ${
                          confirmingDel
                            ? `<button type="button" class="btn btn-sm btn-danger user-confirm-del-btn" data-id="${u.id}">确认删除</button>
                               <button type="button" class="btn btn-sm btn-outline user-cancel-del-btn">取消</button>`
                            : `<button type="button" class="btn btn-sm btn-outline user-del-btn" data-id="${u.id}">删除</button>`
                        }`
                     : '<span class="muted small" style="align-self:center;">当前登录账号</span>'
                 }
               </div>`
        }
      </div>`;
    })
    .join('');

  box.querySelectorAll('.user-reset-pwd-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.confirmDeleteUserId = null;
      state.resetPwdUserId = Number(btn.dataset.id);
      renderUsers();
      box.querySelector(`.user-pwd-input[data-id="${btn.dataset.id}"]`)?.focus();
    });
  });

  box.querySelectorAll('.user-cancel-pwd-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.resetPwdUserId = null;
      renderUsers();
    });
  });

  box.querySelectorAll('.user-save-pwd-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.id);
      const pwd = box.querySelector(`.user-pwd-input[data-id="${id}"]`)?.value || '';
      if (pwd.length < 6) {
        toast('新密码至少 6 位', 'error');
        return;
      }
      try {
        const res = await api(`/api/users/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: pwd }),
        });
        state.resetPwdUserId = null;
        state.users = res.users || [];
        renderUsers();
        toast('密码已重置', 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  box.querySelectorAll('.user-toggle-active-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.id);
      const nextActive = btn.dataset.active !== '1';
      try {
        const res = await api(`/api/users/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ active: nextActive }),
        });
        state.users = res.users || [];
        renderUsers();
        toast(nextActive ? '账号已启用' : '账号已停用', 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  box.querySelectorAll('.user-del-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.resetPwdUserId = null;
      state.confirmDeleteUserId = Number(btn.dataset.id);
      renderUsers();
    });
  });

  box.querySelectorAll('.user-cancel-del-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.confirmDeleteUserId = null;
      renderUsers();
    });
  });

  box.querySelectorAll('.user-confirm-del-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const res = await api(`/api/users/${btn.dataset.id}`, { method: 'DELETE' });
        state.confirmDeleteUserId = null;
        state.users = res.users || [];
        renderUsers();
        toast('已删除账号');
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
}

$('#add-user-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = Object.fromEntries(new FormData(e.target).entries());
  try {
    const res = await api('/api/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    e.target.reset();
    state.users = res.users || [];
    renderUsers();
    toast('已添加登录账户', 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
});

$('#settings-form')?.elements?.ai_provider?.addEventListener('change', (e) => {
  updateAIProviderPlaceholders(e.target.value);
});

$('#webhook-token-input')?.addEventListener('input', updateWebhookPreview);

async function copyText(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${label}已复制`, 'success');
  } catch {
    toast('复制失败，请手动选中复制', 'error');
  }
}

$('#copy-webhook-url-btn')?.addEventListener('click', () => {
  copyText($('#webhook-url-input')?.value || '', 'Webhook 地址');
});

$('#copy-webhook-token-btn')?.addEventListener('click', () => {
  copyText($('#webhook-token-input')?.value || '', 'Webhook Token');
});

$('#copy-webhook-curl-btn')?.addEventListener('click', () => {
  copyText($('#webhook-curl-preview')?.textContent || '', 'curl 示例');
});

$('#rotate-webhook-token-btn')?.addEventListener('click', async () => {
  if (!confirm('重置后旧的 Webhook Token 将立即失效，确定生成新密钥吗？')) return;
  try {
    const res = await api('/api/webhook/rotate-token', { method: 'POST' });
    const input = $('#webhook-token-input');
    if (input) input.value = res.webhook_token || '';
    updateWebhookPreview();
    toast('已生成新的 Webhook Token', 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
});

$('#test-webhook-btn')?.addEventListener('click', async () => {
  const token = $('#webhook-token-input')?.value?.trim();
  if (!token) return toast('请先填写或生成 Webhook Token', 'error');
  try {
    const res = await fetch('/api/webhook/ping', {
      headers: { 'X-Webhook-Token': token },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    toast(`Webhook 连通正常（当前客户库共 ${data.stats?.total ?? 0} 条）`, 'success');
  } catch (err) {
    toast(`Webhook 测试失败: ${err.message}`, 'error');
  }
});

$('#settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = Object.fromEntries(new FormData(e.target).entries());
  try {
    const res = await api('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.warning) {
      toast(res.warning, 'error');
    } else {
      toast('设置已保存', 'success');
    }
    loadMeta();
  } catch (err) {
    toast(err.message, 'error');
  }
});

$('#tg-toggle-btn').addEventListener('click', async () => {
  try {
    const status = await api('/api/telegram/start', { method: 'POST' });
    updateTelegramStatusUI(status);
    toast(`Telegram Bot 已连接: @${status.bot?.username}`, 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
});

// SSE Real-time updates
function connectSSE() {
  if (state.sseSource) {
    state.sseSource.close();
  }
  const es = new EventSource('/api/events');
  state.sseSource = es;
  es.addEventListener('customer_created', () => {
    loadMeta();
    if ($('#tab-customers').classList.contains('active')) loadCustomers();
    toast('收到来自 Telegram 的新名片客户！', 'success');
  });
  es.addEventListener('customer_updated', () => {
    loadMeta();
    if ($('#tab-customers').classList.contains('active')) loadCustomers();
  });
  es.addEventListener('telegram_message', (ev) => {
    loadMeta();
    if ($('#tab-telegram').classList.contains('active')) {
      loadTelegramThreads();
    }
    try {
      const data = JSON.parse(ev.data);
      if (data?.message?.direction === 'in') {
        toast(`收到 Telegram 新消息: ${data.message.content?.slice(0, 30) || ''}`);
      }
    } catch {
      // ignore
    }
  });
  es.addEventListener('telegram_status', (ev) => {
    try {
      updateTelegramStatusUI(JSON.parse(ev.data));
    } catch {
      // ignore
    }
  });
}

// Auth flow
function applyRolePermissions() {
  const user = state.user;
  const isAdmin = user?.role === 'admin';
  document.querySelectorAll('.admin-only').forEach((el) => {
    el.classList.toggle('hidden', !isAdmin);
  });
  if (user) {
    const roleText = isAdmin ? '管理员' : '销售人员';
    $('#sidebar-user-name').textContent = user.name || user.email;
    $('#sidebar-user-role').textContent = roleText;
    $('#settings-current-user').textContent = `当前账号：${user.name || ''} (${user.email}) · 角色：${roleText}`;
  }
  refreshAllCategorySelects();
}

function showLoginScreen() {
  state.user = null;
  if (state.sseSource) {
    state.sseSource.close();
    state.sseSource = null;
  }
  $('#app-shell').classList.add('hidden');
  $('#login-screen').classList.remove('hidden');
}

function showAppShell(user) {
  state.user = user;
  $('#login-error').classList.add('hidden');
  $('#login-screen').classList.add('hidden');
  $('#app-shell').classList.remove('hidden');
  applyRolePermissions();
  loadMeta();
  loadCustomers();
  connectSSE();
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errBox = $('#login-error');
  errBox.classList.add('hidden');
  const payload = Object.fromEntries(new FormData(e.target).entries());
  try {
    const res = await api('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    e.target.reset();
    showAppShell(res.user);
    toast(`欢迎回来，${res.user.name || res.user.email}`, 'success');
  } catch (err) {
    errBox.textContent = err.message;
    errBox.classList.remove('hidden');
  }
});

async function handleLogout() {
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } catch {
    // ignore
  }
  showLoginScreen();
  toast('已退出登录');
}

$('#sidebar-logout-btn').addEventListener('click', handleLogout);
$('#mobile-logout-btn').addEventListener('click', handleLogout);
$('#settings-logout-btn').addEventListener('click', handleLogout);

$('#open-pwd-btn').addEventListener('click', () => openModal('password-modal'));
$('#settings-change-pwd-btn').addEventListener('click', () => openModal('password-modal'));

$('#password-modal-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = Object.fromEntries(new FormData(e.target).entries());
  try {
    await api('/api/auth/password', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    closeModal('password-modal');
    e.target.reset();
    toast('密码修改成功', 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
});

async function bootstrapApp() {
  try {
    const res = await api('/api/auth/me');
    showAppShell(res.user);
  } catch {
    showLoginScreen();
  }
}

bootstrapApp();
