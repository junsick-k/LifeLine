# LifeLine

LifeLine은 사진, 영상, 일기, 채팅 기록, 캘린더, 위치 기록 등을 날짜별로 모아 개인 생애 시간선으로 보여주는 데스크톱 앱입니다.

어두운 공간 위의 시간선, 기록 밀도, 중요한 순간, 생애지도 등을 통해 파일 목록이 아니라 "내 시간이 어떻게 남아 있는지"를 볼 수 있게 만드는 것을 목표로 합니다.

## 주요 기능

- 로컬 폴더 또는 파일을 추가해 사진, 영상, 음악, 일기, 채팅, 캘린더, 위치 기록을 날짜별로 정리합니다.
- 파일명뿐 아니라 가능한 메타데이터를 활용해 기록 날짜를 채웁니다.
- 연도, 월, 일 단위 시간선과 생애지도 모드로 기록 흐름을 볼 수 있습니다.
- 중요한 순간을 북마크처럼 추가하고 생애지도/시간선에서 강조합니다.
- 일 상세 화면에서 사진/영상 미리보기와 기록 종류별 카드를 통해 필요한 기록만 열어볼 수 있습니다.
- 기억 검색과 필터로 일기, 채팅, 파일명, 캘린더, YouTube 기록 등을 찾을 수 있습니다.
- Google Timeline과 사진 GPS 정보가 있으면 해당 날짜의 이동 지도를 볼 수 있습니다.
- 설정에서 지원 형식, 파일 직접 추가, 데이터 최신화 상태, 사운드, 인트로 등을 관리할 수 있습니다.

## 지원 형식

- 사진: `jpg`, `jpeg`, `png`, `webp`, `gif`, `heic`
- 영상: `mp4`, `mov`, `avi`, `mkv`, `webm`
- 음악: `mp3`, `wav`, `flac`, `m4a`, `aac`, `ogg`
- 일기: `txt`, `pdf`, 일부 JSON 백업 형식
- 채팅: Discord HTML/TXT, 카카오톡 TXT
- 캘린더: `.ics`
- 위치 기록: Google Timeline JSON
- YouTube 기록: Google Takeout의 `watch-history.html`, `search-history.html`

## 실행 방법

```powershell
npm.cmd install
npm.cmd run tauri dev
```

Rust 설치 후 현재 터미널에서 `cargo`를 찾지 못하면 새 PowerShell 창을 열거나, 임시로 아래처럼 경로를 추가할 수 있습니다.

```powershell
$env:Path="$env:USERPROFILE\.cargo\bin;$env:Path"
```

빌드는 아래 명령어로 확인합니다.

```powershell
npm.cmd run build
```

Rust 테스트는 `src-tauri` 폴더에서 실행합니다.

```powershell
cargo test
```

## 지도 타일 설정

날짜별 이동 지도는 Jawg 타일을 사용할 수 있습니다.

- 다크 지도: `Jawg.Dark`
- 라이트 지도: `Jawg.Sunny`

프로젝트 루트에 `.env` 파일을 만들고 Jawg 토큰을 넣으면 적용됩니다.

```env
VITE_JAWG_ACCESS_TOKEN=your_jawg_access_token_here
```

실제 토큰은 커밋하지 마세요. `.env`와 `.env.local`은 Git에서 제외됩니다. 토큰이 없으면 앱은 기본 fallback 지도 타일을 사용합니다.

## YouTube 기록 가져오기

LifeLine은 Google Takeout에서 받은 YouTube HTML 기록을 로컬에서 파싱해 날짜별 기록으로 추가할 수 있습니다.

- `watch-history.html`: 시청 시간, 영상 제목, 채널명, 영상 URL을 YouTube 시청기록으로 저장합니다.
- `search-history.html`: 검색 시간, 검색어, 검색 URL을 YouTube 검색기록으로 저장합니다.
- 일 상세 화면에는 `유튜브` 카드로 표시되며, 카드를 누르면 시청기록과 검색기록을 구분해서 볼 수 있습니다.
- 기억 검색과 필터에서도 영상 제목, 채널명, 검색어, URL을 검색할 수 있습니다.
- YouTube 기록은 사용자가 직접 추가한 파일만 로컬에서 처리하며 외부 서버로 전송하지 않습니다.
