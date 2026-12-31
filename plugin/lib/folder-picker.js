import { execFile } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { ManagerError } from './manager.js'

const PICKER_TIMEOUT_MS = 10 * 60 * 1000

function unavailable(detail = '') {
  return new ManagerError(
    'FOLDER_PICKER_UNAVAILABLE',
    '无法打开系统文件夹选择框' + (detail ? '（' + detail + '）' : '') + '。可以直接粘贴文件夹的绝对路径。',
  )
}

function expandHome(raw) {
  let dir = String(raw ?? '').trim()
  if (!dir) return ''
  if (dir === '~') dir = os.homedir()
  else if (/^~[\\/]/.test(dir)) dir = path.join(os.homedir(), dir.slice(2))
  return dir
}

function run(file, args, options) {
  return new Promise((resolve) => {
    execFile(file, args, {
      windowsHide: true,
      timeout: PICKER_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
      ...options,
    }, (error, stdout, stderr) => {
      resolve({ error, stdout: String(stdout || ''), stderr: String(stderr || '') })
    })
  })
}

// Windows PowerShell + WinForms. The selected path is written as base64(UTF-8)
// so non-ASCII paths survive PowerShell/console code pages.
const WINDOWS_PICKER = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName System.Windows.Forms',
  'Add-Type -AssemblyName System.Drawing',
  '$owner = New-Object System.Windows.Forms.Form',
  "$owner.StartPosition = 'CenterScreen'",
  '$owner.TopMost = $true',
  '$owner.ShowInTaskbar = $false',
  "$owner.FormBorderStyle = 'None'",
  '$owner.Size = New-Object System.Drawing.Size(1, 1)',
  '$owner.Opacity = 0',
  '$owner.Show()',
  '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
  "$dialog.Description = '选择已有的项目文件夹（OneTeam 不会复制或移动里面的文件）'",
  '$dialog.ShowNewFolderButton = $false',
  '$initial = $env:ONETEAM_PICKER_INITIAL',
  "if ($initial -and (Test-Path -LiteralPath $initial -PathType Container)) { $dialog.SelectedPath = $initial }",
  '$result = $dialog.ShowDialog($owner)',
  "if ($result -eq [System.Windows.Forms.DialogResult]::OK -and $dialog.SelectedPath) {",
  '  [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($dialog.SelectedPath)))',
  '}',
  '$owner.Close()',
].join('\n')

/**
 * Open the host OS folder chooser. Returns { path, canceled }.
 * The UI also accepts a typed/pasted path, so unsupported environments are not fatal.
 */
export async function pickProjectFolder(initialDir = '') {
  const initial = expandHome(initialDir)
  if (process.platform === 'win32') {
    const encoded = Buffer.from(WINDOWS_PICKER, 'utf16le').toString('base64')
    const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const result = await run(shell, [
      '-NoLogo', '-NoProfile', '-STA', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded,
    ], { env: { ...process.env, ONETEAM_PICKER_INITIAL: initial } })
    if (result.error) {
      if (result.error.code === 'ETIMEDOUT' || result.error.killed) {
        throw new ManagerError('FOLDER_PICKER_TIMEOUT', '文件夹选择框等待超时，请重试或直接粘贴文件夹的绝对路径。')
      }
      const detail = result.stderr.split(/\r?\n/).map((s) => s.trim()).find(Boolean) || ''
      throw unavailable(detail ? detail.slice(0, 160) : (result.error.code || result.error.message || '系统不支持'))
    }
    const raw = result.stdout.trim()
    if (!raw) return { path: null, canceled: true }
    let picked = ''
    try { picked = Buffer.from(raw, 'base64').toString('utf8') } catch { /* handled below */ }
    picked = picked.replace(/\r?\n$/, '').trim()
    if (!picked) throw unavailable('选择器没有返回有效路径')
    return { path: picked, canceled: false }
  }
  if (process.platform === 'darwin') {
    const script = ['POSIX path of (choose folder with prompt "选择已有的项目文件夹")'].join('\n')
    const result = await run('osascript', ['-e', script], { env: { ...process.env } })
    if (result.error) {
      if (/-128/.test(result.stderr)) return { path: null, canceled: true }
      throw unavailable(result.stderr.trim().slice(0, 160) || 'osascript 不可用')
    }
    const picked = result.stdout.trim()
    return picked ? { path: picked, canceled: false } : { path: null, canceled: true }
  }
  throw unavailable('当前系统请直接粘贴路径')
}
