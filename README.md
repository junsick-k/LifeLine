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

## Map tiles

LifeLine can use Jawg map tiles for the day map view:

- Dark map: `Jawg.Dark`
- Light map: `Jawg.Sunny`

Create a `.env` file in the project root and add your Jawg access token:

```env
VITE_JAWG_ACCESS_TOKEN=your_jawg_access_token_here
```

Do not commit real tokens. `.env` and `.env.local` are ignored by Git. If no Jawg token is configured, LifeLine falls back to the built-in fallback map tiles so the app still works.
