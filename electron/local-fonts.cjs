const { execFile } = require('node:child_process');
const path = require('node:path');
const { promisify } = require('node:util');
const { normalizeFontFamily } = require('./font-choice.mjs');

const run = promisify(execFile);
const windowsFontQuery = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName PresentationCore
$families = foreach ($family in [Windows.Media.Fonts]::SystemFontFamilies) {
  $typeface = [Windows.Media.Typeface]::new($family, [Windows.FontStyles]::Normal, [Windows.FontWeights]::Normal, [Windows.FontStretches]::Normal)
  $glyphs = $null
  $monospace = $false
  if ($typeface.TryGetGlyphTypeface([ref]$glyphs) -and -not $glyphs.Symbol) {
    $map = $glyphs.CharacterToGlyphMap
    $widths = $glyphs.AdvanceWidths
    if ($map.ContainsKey(48) -and $map.ContainsKey(87) -and $map.ContainsKey(105)) {
      # Compare the advance widths of 0, W and i in the regular face.
      $width = $widths[$map[87]]
      $monospace = $width -gt 0 -and [Math]::Abs($width - $widths[$map[105]]) -lt 0.0001 -and [Math]::Abs($width - $widths[$map[48]]) -lt 0.0001
    }
  }
  [pscustomobject]@{ family = $family.Source; monospace = $monospace }
}
ConvertTo-Json -InputObject @($families) -Compress`;

let pending;
function listLocalFonts() {
  if (process.platform !== 'win32') return Promise.resolve([]);
  if (!pending) {
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    pending = run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', windowsFontQuery], {
      encoding: 'utf8', windowsHide: true, timeout: 8000, maxBuffer: 1024 * 1024,
    }).then(({ stdout }) => {
      const rows = JSON.parse(stdout);
      return Array.isArray(rows) ? rows.flatMap(row => {
        const family = normalizeFontFamily(row?.family);
        return family ? [{ family, monospace: row.monospace === true }] : [];
      }) : [];
    }).catch(() => []).finally(() => { pending = undefined; });
  }
  return pending;
}

module.exports = { listLocalFonts };
