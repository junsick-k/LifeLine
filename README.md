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

## YouTube 기록 가져오기

LifeLine은 Google Takeout에서 받은 YouTube HTML 기록을 로컬에서 파싱해 날짜별 기록으로 추가할 수 있습니다.

- `watch-history.html`: 시청 시간, 영상 제목, 채널명, 영상 URL을 유튜브 시청기록으로 저장합니다.
- `search-history.html`: 검색 시간, 검색어, 검색 URL을 유튜브 검색기록으로 저장합니다.
- 일 상세 화면에는 `유튜브` 카드로 표시되고, 카드 안에서 시청기록과 검색기록을 구분해서 볼 수 있습니다.
- 기억 검색과 필터의 기록 종류에도 YouTube 기록이 포함됩니다.
- YouTube 기록은 사용자가 직접 추가한 파일만 처리하며, 데이터는 외부 서버로 전송하지 않습니다.
