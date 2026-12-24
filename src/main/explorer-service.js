'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const EXPLORER_NETWORK_TIMEOUT_MS = 3000;
const NETWORK_SCAN_TIMEOUT_MS = 8000;
const SYSTEM_HIDDEN_ROOT_DIRS = new Set([
  '$recycle.bin',
  'system volume information',
  'config.msi',
  'recovery',
  'msocache',
  '$windows.~bt',
  '$windows.~ws',
]);

function getErrorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function createExplorerService({ imageExtensions }) {
  const knownNetworkDriveLetters = new Set();

  function isNetworkTargetPath(targetPath) {
    if (typeof targetPath !== 'string') return false;
    const trimmed = targetPath.trim();
    if (/^\\\\/.test(trimmed)) return true;
    const m = /^([a-zA-Z]):/.exec(trimmed);
    if (m && knownNetworkDriveLetters.has(m[1].toUpperCase())) return true;
    return false;
  }

  function runPowerShellEncoded(scriptText, timeoutMs = EXPLORER_NETWORK_TIMEOUT_MS) {
    return new Promise((resolve) => {
      if (process.platform !== 'win32') {
        resolve({ ok: false, timedOut: false, stdout: '', stderr: 'not win32' });
        return;
      }
      const wrapped =
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n' +
        '$OutputEncoding = [System.Text.Encoding]::UTF8\n' +
        scriptText;
      const encoded = Buffer.from(wrapped, 'utf16le').toString('base64');
      let settled = false;
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        { windowsHide: true }
      );
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          child.kill('SIGKILL');
        } catch {
          // 忽略终止异常。
        }
        resolve({ ok: false, timedOut: true, stdout, stderr: '访问超时' });
      }, timeoutMs);

      child.stdout?.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr?.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, timedOut: false, stdout, stderr: getErrorMessage(err) });
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: code === 0, timedOut: false, stdout, stderr });
      });
    });
  }

  async function listRootsWindows() {
    const ps = `
$drives = @()
$smbByLocal = @{}
$smbUncOnly = @()
try {
  $mappings = Get-SmbMapping -ErrorAction SilentlyContinue
  foreach ($m in $mappings) {
    $local = if ($m.LocalPath) { $m.LocalPath.Trim().TrimEnd('\\').ToUpper() } else { '' }
    $remote = if ($m.RemotePath) { $m.RemotePath.Trim() } else { '' }
    if ($local -and $remote) {
      $smbByLocal[$local] = $remote
    } elseif (-not $local -and $remote) {
      $smbUncOnly += [PSCustomObject]@{ name = $remote; path = $remote; kind = 'smb'; isNetwork = $true; remotePath = $remote }
    }
  }
} catch {}

foreach ($d in [System.IO.DriveInfo]::GetDrives()) {
  $root = $d.Name
  $letter = $root.TrimEnd('\\').ToUpper()
  $type = [string]$d.DriveType
  if ($type -eq 'Network') {
    $remote = if ($smbByLocal.ContainsKey($letter)) { $smbByLocal[$letter] } else { '' }
    $label = if ($remote) { "$letter ($remote)" } else { "网络驱动器 ($letter)" }
    $drives += [PSCustomObject]@{ name = $label; path = $root; kind = 'network-drive'; isNetwork = $true; remotePath = $remote }
  } elseif ($type -eq 'Fixed' -or $type -eq 'Removable') {
    $vol = ''
    try {
      if ($d.IsReady) { $vol = [string]$d.VolumeLabel }
    } catch {}
    $prefix = if ($vol) { $vol } elseif ($type -eq 'Removable') { '可移动磁盘' } else { '本地磁盘' }
    $drives += [PSCustomObject]@{ name = "$prefix ($letter)"; path = $root; kind = 'drive'; isNetwork = $false; remotePath = '' }
  }
}

$all = @($drives) + @($smbUncOnly)
if ($all.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject $all -Compress -Depth 3 }
`;
    const res = await runPowerShellEncoded(ps, 4000);
    if (res.ok && res.stdout.trim()) {
      try {
        const parsed = JSON.parse(res.stdout.trim());
        const list = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
        knownNetworkDriveLetters.clear();
        for (const item of list) {
          if (item?.isNetwork && typeof item.path === 'string') {
            const m = /^([a-zA-Z]):/.exec(item.path);
            if (m) knownNetworkDriveLetters.add(m[1].toUpperCase());
          }
        }
        return list;
      } catch {
        // 解析失败时走兜底探测。
      }
    }

    const fallback = [];
    for (let code = 67; code <= 90; code += 1) {
      const letter = `${String.fromCharCode(code)}:`;
      const root = `${letter}\\`;
      try {
        await fs.access(root);
        fallback.push({ name: `磁盘 (${letter})`, path: root, kind: 'drive', isNetwork: false, remotePath: '' });
      } catch {
        // 忽略不存在的盘符。
      }
    }
    return fallback;
  }

  async function listSubdirs(dirPath, isNetwork) {
    const isDriveRoot = /^[a-zA-Z]:\\?$/.test(dirPath.trim());
    if (process.platform === 'win32' && (isNetwork || isNetworkTargetPath(dirPath))) {
      const escaped = dirPath.replace(/'/g, "''");
      const ps = `
$p = '${escaped}'
if (-not (Test-Path -LiteralPath $p -PathType Container)) {
  Write-Error '目录不存在或无法访问'
  exit 2
}
$items = @()
try {
  $dirs = [System.IO.Directory]::EnumerateDirectories($p)
  foreach ($full in $dirs) {
    $name = [System.IO.Path]::GetFileName($full)
    if ($name) { $items += [PSCustomObject]@{ name = $name; path = $full } }
  }
} catch {
  Write-Error $_.Exception.Message
  exit 3
}
if ($items.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject $items -Compress -Depth 2 }
`;
      const res = await runPowerShellEncoded(ps, EXPLORER_NETWORK_TIMEOUT_MS);
      if (res.timedOut) {
        return {
          ok: false,
          timedOut: true,
          error: `访问网络路径超时（超过 ${Math.round(EXPLORER_NETWORK_TIMEOUT_MS / 1000)} 秒），请检查网络连接或共享状态。`,
        };
      }
      if (!res.ok) {
        return {
          ok: false,
          timedOut: false,
          error: (res.stderr || '无法访问该网络目录').trim().slice(0, 200),
        };
      }
      try {
        const parsed = res.stdout.trim() ? JSON.parse(res.stdout.trim()) : [];
        const rawList = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
        const entries = rawList
          .filter((item) => item && typeof item.name === 'string' && typeof item.path === 'string')
          .filter((item) => !isDriveRoot || !SYSTEM_HIDDEN_ROOT_DIRS.has(item.name.toLowerCase()))
          .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }));
        return { ok: true, entries };
      } catch (err) {
        return { ok: false, timedOut: false, error: `解析目录列表失败：${getErrorMessage(err)}` };
      }
    }

    try {
      const dirents = await fs.readdir(dirPath, { withFileTypes: true });
      const entries = dirents
        .filter((entry) => entry.isDirectory())
        .filter((entry) => !isDriveRoot || !SYSTEM_HIDDEN_ROOT_DIRS.has(entry.name.toLowerCase()))
        .map((entry) => ({
          name: entry.name,
          path: path.join(dirPath, entry.name),
        }))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }));
      return { ok: true, entries };
    } catch (error) {
      return {
        ok: false,
        timedOut: false,
        error: getErrorMessage(error),
      };
    }
  }

  async function probeNetworkDirAccess(dirPath) {
    const escaped = dirPath.replace(/'/g, "''");
    const ps = `
$p = '${escaped}'
if (Test-Path -LiteralPath $p -PathType Container) {
  [void][System.IO.Directory]::GetFileSystemEntries($p)
  'OK'
} else {
  exit 2
}
`;
    const res = await runPowerShellEncoded(ps, EXPLORER_NETWORK_TIMEOUT_MS);
    if (res.timedOut) {
      return {
        ok: false,
        timedOut: true,
        error: `访问网络文件夹超时（超过 ${Math.round(EXPLORER_NETWORK_TIMEOUT_MS / 1000)} 秒），请检查网络连接或共享状态。`,
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        timedOut: false,
        error: '无法访问该网络文件夹，可能已断开连接或无访问权限。',
      };
    }
    return { ok: true };
  }

  async function scanNetworkImageFolder(folderPath, timeoutMs = NETWORK_SCAN_TIMEOUT_MS) {
    const escaped = folderPath.replace(/'/g, "''");
    const exts = Array.from(imageExtensions)
      .map((e) => `'${e}'`)
      .join(',');
    const ps = `
$p = '${escaped}'
$allowed = @(${exts})
if (-not (Test-Path -LiteralPath $p -PathType Container)) {
  Write-Error '目录不存在或无法访问'
  exit 2
}
$items = @()
try {
  $di = [System.IO.DirectoryInfo]::new($p)
  foreach ($f in $di.EnumerateFiles()) {
    $ext = $f.Extension.ToLowerInvariant()
    if ($allowed -contains $ext) {
      $items += [PSCustomObject]@{
        name = $f.Name
        path = $f.FullName
        size = [int64]$f.Length
        modifiedAt = $f.LastWriteTimeUtc.ToString('o')
        modifiedAtMs = [int64]([DateTimeOffset]$f.LastWriteTimeUtc).ToUnixTimeMilliseconds()
        createdAtMs = [int64]([DateTimeOffset]$f.CreationTimeUtc).ToUnixTimeMilliseconds()
      }
    }
  }
} catch {
  Write-Error $_.Exception.Message
  exit 3
}
if ($items.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject $items -Compress -Depth 2 }
`;
    const res = await runPowerShellEncoded(ps, timeoutMs);
    if (res.timedOut) {
      const err = new Error(`扫描网络文件夹超时（超过 ${Math.round(timeoutMs / 1000)} 秒），请检查网络连接或共享状态。`);
      err.timedOut = true;
      throw err;
    }
    if (!res.ok) {
      throw new Error((res.stderr || '无法读取该网络文件夹').trim().slice(0, 200));
    }
    const parsed = res.stdout.trim() ? JSON.parse(res.stdout.trim()) : [];
    const list = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
    return list
      .filter((item) => item && typeof item.name === 'string' && typeof item.path === 'string')
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }))
      .map((item) => ({
        name: item.name,
        path: item.path,
        url: pathToFileURL(item.path).href,
        size: Number(item.size) || 0,
        modifiedAt: String(item.modifiedAt || ''),
        modifiedAtMs: Number(item.modifiedAtMs) || 0,
        createdAtMs: Number(item.createdAtMs) > 0 ? Number(item.createdAtMs) : Number(item.modifiedAtMs) || 0,
      }));
  }

  return {
    EXPLORER_NETWORK_TIMEOUT_MS,
    NETWORK_SCAN_TIMEOUT_MS,
    isNetworkTargetPath,
    listRootsWindows,
    listSubdirs,
    probeNetworkDirAccess,
    scanNetworkImageFolder,
  };
}

module.exports = {
  createExplorerService,
};
