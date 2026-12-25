'use strict';

/* --------------------------------------------------------------------------
   左下角标签切换 & 资源管理器文件夹树
   -------------------------------------------------------------------------- */

let leftBottomTab = 'exif'; // 'exif' | 'explorer'
const explorerState = {
  rootsLoaded: false,
  rootsLoading: false,
  rootsPromise: null,
  myComputerExpanded: true,
  roots: [], // root node objects
  nodesByKey: new Map(), // normalizedPath -> node
  selectedKey: '',
  contextNode: null,
  revealToken: 0,
};

function setLeftBottomTab(tab, { persist = false } = {}) {
  if (typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive() && tab === 'explorer') {
    return;
  }
  const next = tab === 'explorer' ? 'explorer' : 'exif';
  leftBottomTab = next;
  const isExif = next === 'exif';

  els.exifTabExif?.classList.toggle('is-active', isExif);
  els.exifTabExif?.setAttribute('aria-selected', String(isExif));
  els.exifTabExplorer?.classList.toggle('is-active', !isExif);
  els.exifTabExplorer?.setAttribute('aria-selected', String(!isExif));

  if (els.exifBody) els.exifBody.hidden = !isExif;
  if (els.explorerBody) els.explorerBody.hidden = isExif;
  if (els.explorerRefreshRootsBtn) els.explorerRefreshRootsBtn.hidden = isExif;

  if (persist) {
    api?.saveLayoutState?.({ leftBottomTab: next }).catch(() => {});
  }

  if (!isExif) {
    void ensureExplorerRootsLoaded().then(() => {
      if (currentFolderPathClient) {
        const key = normalizeExplorerPathKey(currentFolderPathClient);
        if (!explorerState.nodesByKey.has(key)) {
          void revealFolderInExplorer(currentFolderPathClient);
        } else {
          scrollExplorerNodeIntoView(key);
        }
      }
    });
  }
}

function normalizeExplorerPathKey(dirPath) {
  const raw = String(dirPath || '').trim().replace(/\//g, '\\');
  if (!raw) return '';
  if (/^[a-zA-Z]:\\?$/.test(raw)) return `${raw[0].toLowerCase()}:\\`;
  const trimmed = raw.replace(/\\+$/, '');
  return trimmed.toLowerCase();
}

function createExplorerNode({ name, path: nodePath, kind = 'folder', isNetwork = false, remotePath = '' }) {
  const key = normalizeExplorerPathKey(nodePath);
  const existing = explorerState.nodesByKey.get(key);
  if (existing) {
    existing.name = name || existing.name;
    existing.path = nodePath || existing.path;
    existing.kind = kind || existing.kind;
    existing.isNetwork = Boolean(isNetwork || existing.isNetwork);
    if (remotePath) existing.remotePath = remotePath;
    return existing;
  }
  const node = {
    key,
    name,
    path: nodePath,
    kind,
    isNetwork: Boolean(isNetwork),
    remotePath,
    expanded: false,
    loaded: false,
    loading: false,
    children: [],
  };
  explorerState.nodesByKey.set(key, node);
  return node;
}

async function ensureExplorerRootsLoaded({ force = false } = {}) {
  if (!api?.listExplorerRoots) return;
  if (explorerState.rootsPromise && !force) return explorerState.rootsPromise;
  if (explorerState.rootsLoaded && !force) return;

  explorerState.rootsLoading = true;
  if (els.explorerRefreshRootsBtn) els.explorerRefreshRootsBtn.disabled = true;
  renderExplorerTree();

  const task = (async () => {
    try {
      const res = await api.listExplorerRoots();
      const list = Array.isArray(res?.roots) ? res.roots : [];
      const nextRoots = list.map((item) =>
        createExplorerNode({
          name: item.name || item.path,
          path: item.path,
          kind: item.kind || 'drive',
          isNetwork: Boolean(item.isNetwork),
          remotePath: item.remotePath || '',
        })
      );
      explorerState.roots = nextRoots;
      explorerState.rootsLoaded = true;
    } catch {
      explorerState.rootsLoaded = true;
    } finally {
      explorerState.rootsLoading = false;
      explorerState.rootsPromise = null;
      if (els.explorerRefreshRootsBtn) els.explorerRefreshRootsBtn.disabled = false;
      renderExplorerTree();
    }
  })();

  explorerState.rootsPromise = task;
  return task;
}

async function loadExplorerSubdirs(node, { force = false, silentAlert = false } = {}) {
  if (!node || !api?.listExplorerSubdirs) return false;
  if (node.loading) return false;
  if (node.loaded && !force) return true;

  node.loading = true;
  renderExplorerTree();
  try {
    const res = await api.listExplorerSubdirs(node.path, { isNetwork: node.isNetwork });
    if (!res?.ok) {
      node.loading = false;
      renderExplorerTree();
      if (!silentAlert && (res?.timedOut || node.isNetwork)) {
        await api.showExplorerAlert?.({
          type: 'warning',
          title: res?.timedOut ? '访问网络资源超时' : '无法访问目录',
          message: `无法展开「${node.name || node.path}」`,
          detail: res?.error || '请检查网络连接或访问权限。',
        });
      } else if (!silentAlert && res?.error) {
        showToast(`无法展开目录：${res.error}`, 'warning', 3000);
      }
      return false;
    }
    const entries = Array.isArray(res.entries) ? res.entries : [];
    node.children = entries.map((entry) =>
      createExplorerNode({
        name: entry.name,
        path: entry.path,
        kind: 'folder',
        isNetwork: node.isNetwork,
      })
    );
    node.loaded = true;
    node.loading = false;
    renderExplorerTree();
    return true;
  } catch (error) {
    node.loading = false;
    renderExplorerTree();
    if (!silentAlert) {
      showToast(`读取目录失败：${getErrorMessage(error)}`, 'warning', 3000);
    }
    return false;
  }
}

async function toggleExplorerNode(node) {
  if (!node || node.loading) return;
  if (node.expanded) {
    node.expanded = false;
    renderExplorerTree();
    return;
  }
  const ok = await loadExplorerSubdirs(node);
  if (ok) {
    node.expanded = true;
    renderExplorerTree();
  }
}

function splitPathAncestors(folderPath) {
  const raw = String(folderPath || '').trim().replace(/\//g, '\\');
  if (!raw) return [];

  // Windows UNC: \\server\share\sub1\sub2
  if (raw.startsWith('\\\\')) {
    const parts = raw.slice(2).split('\\').filter(Boolean);
    if (parts.length < 2) return [raw];
    const root = `\\\\${parts[0]}\\${parts[1]}`;
    const chain = [root];
    let curr = root;
    for (let i = 2; i < parts.length; i += 1) {
      curr = `${curr}\\${parts[i]}`;
      chain.push(curr);
    }
    return chain;
  }

  // Windows 盘符: E:\dir1\dir2
  const driveMatch = /^([a-zA-Z]:)(?:\\(.*))?$/.exec(raw);
  if (driveMatch) {
    const driveRoot = `${driveMatch[1].toUpperCase()}\\`;
    const rest = (driveMatch[2] || '').split('\\').filter(Boolean);
    const chain = [driveRoot];
    let curr = driveRoot;
    for (const seg of rest) {
      curr = curr.endsWith('\\') ? `${curr}${seg}` : `${curr}\\${seg}`;
      chain.push(curr);
    }
    return chain;
  }

  // POSIX 路径兜底
  const segs = raw.split('/').filter(Boolean);
  const chain = ['/'];
  let curr = '';
  for (const seg of segs) {
    curr = `${curr}/${seg}`;
    chain.push(curr);
  }
  return chain;
}

async function revealFolderInExplorer(folderPath) {
  if (!folderPath) return;
  const token = ++explorerState.revealToken;
  await ensureExplorerRootsLoaded();
  if (token !== explorerState.revealToken) return;

  const chain = splitPathAncestors(folderPath);
  if (chain.length === 0) return;

  explorerState.myComputerExpanded = true;
  const rootPath = chain[0];
  const rootKey = normalizeExplorerPathKey(rootPath);
  let currentNode = explorerState.roots.find((n) => n.key === rootKey) || null;

  // 若打开的是未在列表中的 UNC 共享路径，动态挂载到此电脑下。
  if (!currentNode && rootPath.startsWith('\\\\')) {
    currentNode = createExplorerNode({
      name: rootPath,
      path: rootPath,
      kind: 'smb',
      isNetwork: true,
      remotePath: rootPath,
    });
    explorerState.roots.push(currentNode);
  }
  if (!currentNode) {
    renderExplorerTree();
    return;
  }

  for (let i = 0; i < chain.length; i += 1) {
    if (token !== explorerState.revealToken) return;
    const ok = await loadExplorerSubdirs(currentNode, { silentAlert: true });
    if (token !== explorerState.revealToken) return;
    if (!ok) break;
    currentNode.expanded = true;

    if (i + 1 < chain.length) {
      const nextKey = normalizeExplorerPathKey(chain[i + 1]);
      const child = currentNode.children.find((c) => c.key === nextKey);
      if (!child) break;
      currentNode = child;
    }
  }

  if (token !== explorerState.revealToken) return;
  explorerState.selectedKey = currentNode.key;
  renderExplorerTree();
  scrollExplorerNodeIntoView(currentNode.key);
}

function scrollExplorerNodeIntoView(nodeKey) {
  if (!nodeKey || !els.explorerTree || leftBottomTab !== 'explorer') return;
  window.requestAnimationFrame(() => {
    const row = els.explorerTree.querySelector(`.explorer-row[data-key="${CSS.escape(nodeKey)}"]`);
    row?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
}

function hideExplorerContextMenu() {
  if (els.explorerContextMenu) els.explorerContextMenu.hidden = true;
  explorerState.contextNode = null;
}

function showExplorerContextMenu(node, clientX, clientY) {
  if (!els.explorerContextMenu || !node) return;
  explorerState.contextNode = node;
  const isCurrent = Boolean(
    currentFolderPathClient && normalizeExplorerPathKey(currentFolderPathClient) === node.key
  );

  if (els.explorerCtxOpen) {
    els.explorerCtxOpen.hidden = isCurrent;
    els.explorerCtxOpen.disabled = busy.open || busy.save;
  }
  if (els.explorerCtxRefresh) {
    els.explorerCtxRefresh.hidden = !isCurrent;
    els.explorerCtxRefresh.disabled = busy.open || busy.save || folderProgressiveLoading;
  }

  els.explorerContextMenu.hidden = false;
  const menuRect = els.explorerContextMenu.getBoundingClientRect();
  const maxX = Math.max(8, window.innerWidth - menuRect.width - 8);
  const maxY = Math.max(8, window.innerHeight - menuRect.height - 8);
  els.explorerContextMenu.style.left = `${Math.min(Math.max(8, clientX), maxX)}px`;
  els.explorerContextMenu.style.top = `${Math.min(Math.max(8, clientY), maxY)}px`;
}

async function openFolderFromExplorer(node) {
  if (!node || !node.path) return;
  if (busy.open || busy.save) return;
  if (!api?.openFolderByPath) return;

  const isCurrent = Boolean(
    currentFolderPathClient && normalizeExplorerPathKey(currentFolderPathClient) === node.key
  );
  if (isCurrent) {
    showToast('当前已打开该文件夹；右键可选择「重新读取文件夹」增量刷新', 'info', 2600);
    return;
  }

  if (!(await ensureExifToolReady())) return;
  if (!(await confirmBeforeFolderAction('切换文件夹'))) return;

  setBusy('open', true);
  try {
    const result = await api.openFolderByPath(node.path, { isNetwork: node.isNetwork });
    if (!result) return;

    if (result.canceled && result.error) {
      await api.showExplorerAlert?.({
        type: 'warning',
        title: result.timedOut ? '访问网络文件夹超时' : '无法打开文件夹',
        message: `无法访问「${node.name || node.path}」`,
        detail: result.error,
      });
      return;
    }
    if (result.canceled) return;

    if (result.error) {
      showToast(result.error, 'error', 3600);
      return;
    }

    const images = Array.isArray(result.images) ? result.images : [];
    if (images.length === 0) {
      await api?.closeFolder?.().catch(() => {});
      setEmptyState();
      void revealFolderInExplorer(node.path);
      showToast(
        `「${result.folderName}」中没有可显示的照片（支持 JPG / JPEG / BMP / PNG / TIF / TIFF / DNG / CR2 / CR3 / NEF / ARW / RAF / ORF / RW2）`,
        'info',
        4600
      );
      return;
    }

    loadLocalFolder(result);
    if (result.progressive) {
      showToast(`已打开「${result.folderName}」，共 ${images.length} 张照片，正在后台读取信息…`, 'info', 2800);
    } else {
      const gpsCount = images.filter((image) => image.hasGps).length;
      showToast(
        `已载入「${result.folderName}」中的 ${images.length} 张照片 · ${gpsCount} 张含 GPS 信息`,
        'success',
        3600
      );
    }
  } catch (error) {
    showToast(`打开文件夹失败：${getErrorMessage(error)}`, 'error');
  } finally {
    hideFolderLoading();
    setBusy('open', false);
  }
}

function renderExplorerTree() {
  if (!els.explorerTree) return;
  const fragment = document.createDocumentFragment();
  const currentKey = currentFolderPathClient ? normalizeExplorerPathKey(currentFolderPathClient) : '';

  // 虚拟根节点：此电脑
  const pcRow = document.createElement('div');
  pcRow.className = 'explorer-row explorer-row-root';
  pcRow.style.setProperty('--depth', '0');
  pcRow.setAttribute('role', 'treeitem');
  pcRow.setAttribute('aria-expanded', String(explorerState.myComputerExpanded));

  const pcToggle = document.createElement('button');
  pcToggle.type = 'button';
  pcToggle.className = 'explorer-toggle';
  pcToggle.textContent = explorerState.myComputerExpanded ? '▾' : '▸';
  pcToggle.setAttribute('aria-label', explorerState.myComputerExpanded ? '收起此电脑' : '展开此电脑');
  pcToggle.addEventListener('click', (event) => {
    event.stopPropagation();
    explorerState.myComputerExpanded = !explorerState.myComputerExpanded;
    renderExplorerTree();
  });

  const pcIcon = document.createElement('span');
  pcIcon.className = 'explorer-icon';
  pcIcon.innerHTML = '<svg class="icon"><use href="#i-layers"/></svg>';

  const pcLabel = document.createElement('span');
  pcLabel.className = 'explorer-label';
  pcLabel.textContent = '此电脑';

  pcRow.append(pcToggle, pcIcon, pcLabel);
  pcRow.addEventListener('click', () => {
    explorerState.myComputerExpanded = !explorerState.myComputerExpanded;
    renderExplorerTree();
  });
  fragment.append(pcRow);

  if (explorerState.myComputerExpanded) {
    if (explorerState.rootsLoading && explorerState.roots.length === 0) {
      const loadingEl = document.createElement('div');
      loadingEl.className = 'explorer-status';
      loadingEl.style.setProperty('--depth', '1');
      loadingEl.textContent = '正在枚举磁盘与已连接网络资源…';
      fragment.append(loadingEl);
    } else if (explorerState.roots.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'explorer-status';
      emptyEl.style.setProperty('--depth', '1');
      emptyEl.textContent = '未检测到可用磁盘分区';
      fragment.append(emptyEl);
    } else {
      const appendNode = (node, depth) => {
        const isCurrent = Boolean(currentKey && node.key === currentKey);
        const isSelected = explorerState.selectedKey === node.key;
        const row = document.createElement('div');
        row.className =
          'explorer-row' +
          (isSelected ? ' is-selected' : '') +
          (isCurrent ? ' is-current-folder' : '') +
          (node.isNetwork ? ' is-network' : '');
        row.dataset.key = node.key;
        row.style.setProperty('--depth', String(depth));
        row.title = node.path;
        row.setAttribute('role', 'treeitem');
        row.setAttribute('aria-expanded', String(node.expanded));
        row.setAttribute('aria-selected', String(isSelected));

        const toggle = document.createElement('button');
        toggle.type = 'button';
        const knownEmpty = node.loaded && node.children.length === 0;
        toggle.className = `explorer-toggle${knownEmpty ? ' is-empty' : ''}`;
        toggle.textContent = node.loading ? '…' : knownEmpty ? '·' : node.expanded ? '▾' : '▸';
        toggle.setAttribute('aria-label', node.expanded ? '收起子目录' : '展开子目录');
        toggle.addEventListener('click', (event) => {
          event.stopPropagation();
          if (knownEmpty) return;
          void toggleExplorerNode(node);
        });

        const icon = document.createElement('span');
        icon.className = 'explorer-icon';
        icon.innerHTML = '<svg class="icon"><use href="#i-folder"/></svg>';

        const label = document.createElement('span');
        label.className = 'explorer-label';
        label.textContent = node.name;

        row.append(toggle, icon, label);
        if (node.isNetwork && depth === 1) {
          const netBadge = document.createElement('span');
          netBadge.className = 'explorer-badge';
          netBadge.textContent = '网络';
          row.append(netBadge);
        }
        if (isCurrent) {
          const openBadge = document.createElement('span');
          openBadge.className = 'explorer-badge explorer-badge-open';
          openBadge.textContent = '当前';
          row.append(openBadge);
        }

        // 单击仅高亮选中，绝不载入文件夹，防止误操作开销。
        row.addEventListener('click', () => {
          explorerState.selectedKey = node.key;
          renderExplorerTree();
        });
        // 双击打开该文件夹。
        row.addEventListener('dblclick', (event) => {
          event.preventDefault();
          event.stopPropagation();
          explorerState.selectedKey = node.key;
          void openFolderFromExplorer(node);
        });
        // 右键弹出打开 / 重新读取菜单。
        row.addEventListener('contextmenu', (event) => {
          event.preventDefault();
          event.stopPropagation();
          explorerState.selectedKey = node.key;
          renderExplorerTree();
          showExplorerContextMenu(node, event.clientX, event.clientY);
        });

        fragment.append(row);

        if (node.expanded) {
          if (node.loading && node.children.length === 0) {
            const st = document.createElement('div');
            st.className = 'explorer-status';
            st.style.setProperty('--depth', String(depth + 1));
            st.textContent = '正在读取子目录…';
            fragment.append(st);
          } else {
            for (const child of node.children) {
              appendNode(child, depth + 1);
            }
          }
        }
      };

      for (const root of explorerState.roots) {
        appendNode(root, 1);
      }
    }
  }

  els.explorerTree.replaceChildren(fragment);
}
