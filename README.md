# LifeLine

Personal life archive desktop app prototype.

## First goal

- Scan a local folder.
- Detect photos, videos, PDF diaries, and chat exports.
- Extract dates from filenames like `20260428` or `2026-04-28`.
- Show records on a year/month/day timeline.

## Run

```powershell
npm.cmd install
npm.cmd run tauri dev
```

If `cargo` is not available in the current terminal after installing Rust, open a new PowerShell window or add this temporarily:

```powershell
$env:Path="$env:USERPROFILE\.cargo\bin;$env:Path"
```
