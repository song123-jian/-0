const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');

const WINDOWS_RETRY_DELAYS = [30, 100, 250];

const execFileAsync = promisify(execFile);
const windowsReplaceCommand = Buffer.from(String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class ScodexAtomicRename {
    private const uint DeleteAccess = 0x00010000;
    private const uint ShareAll = 7;
    private const uint OpenExisting = 3;
    private const uint OpenReparsePoint = 0x00200000;
    private const int FileRenameInfoEx = 22;
    private const int ReplaceIfExists = 1;
    private const int PosixSemantics = 2;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(string path, uint access, uint share,
        IntPtr security, uint creation, uint flags, IntPtr templateFile);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetFileInformationByHandle(SafeFileHandle file, int infoClass,
        IntPtr information, uint size);

    public static void Replace(string source, string target) {
        // A reader that did not share DELETE must still prevent replacement.
        using (var oldFile = OpenForDeletion(target))
        using (var replacement = OpenForDeletion(source)) {
            byte[] name = Encoding.Unicode.GetBytes(target);
            int lengthOffset = IntPtr.Size * 2;
            int nameOffset = lengthOffset + sizeof(int);
            int size = nameOffset + name.Length + sizeof(char);
            IntPtr info = Marshal.AllocHGlobal(size);
            try {
                Marshal.WriteInt32(info, ReplaceIfExists | PosixSemantics);
                Marshal.WriteIntPtr(info, IntPtr.Size, IntPtr.Zero);
                Marshal.WriteInt32(info, lengthOffset, name.Length);
                Marshal.Copy(name, 0, IntPtr.Add(info, nameOffset), name.Length);
                Marshal.WriteInt16(info, nameOffset + name.Length, 0);
                if (!SetFileInformationByHandle(replacement, FileRenameInfoEx, info, (uint)size))
                    throw new Win32Exception(Marshal.GetLastWin32Error());
            } finally { Marshal.FreeHGlobal(info); }
        }
    }

    private static SafeFileHandle OpenForDeletion(string path) {
        var file = CreateFileW(path, DeleteAccess, ShareAll, IntPtr.Zero,
            OpenExisting, OpenReparsePoint, IntPtr.Zero);
        if (!file.IsInvalid) return file;
        int error = Marshal.GetLastWin32Error();
        file.Dispose();
        throw new Win32Exception(error);
    }
}
'@
[ScodexAtomicRename]::Replace($env:SCODEX_ATOMIC_SOURCE, $env:SCODEX_ATOMIC_TARGET)
`, 'utf16le').toString('base64');

async function replaceWithSharedReader(source, target) {
  await execFileAsync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', windowsReplaceCommand], {
    windowsHide: true,
    timeout: 5000,
    env: {
      ...process.env,
      SCODEX_ATOMIC_SOURCE: path.toNamespacedPath(source),
      SCODEX_ATOMIC_TARGET: path.toNamespacedPath(target),
    },
  });
}

async function replaceFile(temporary, target) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rename(temporary, target);
      return;
    } catch (error) {
      if (process.platform !== 'win32' || !['EPERM', 'EBUSY'].includes(error.code)) throw error;
      if (attempt === WINDOWS_RETRY_DELAYS.length) {
        if (error.syscall !== 'rename') throw error;
        try { await replaceWithSharedReader(temporary, target); return; }
        catch { throw error; }
      }
      await delay(WINDOWS_RETRY_DELAYS[attempt]);
    }
  }
}

async function atomicWrite(target, data) {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.scodex-${randomUUID()}.tmp`;
  const handle = await fs.open(temporary, 'wx');
  try {
    try { await handle.writeFile(data); }
    finally { await handle.close(); }
    await replaceFile(temporary, target);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

module.exports = { atomicWrite };
