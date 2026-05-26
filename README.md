# LifeLine

LifeLine은 사진, 영상, 음악, 일기, 채팅 기록, 캘린더, 위치 기록을 날짜별로 모아 개인의 시간을 시간선으로 보여주는 데스크톱 앱입니다.

어두운 공간 위의 시간선, 기록 밀도, 중요한 순간, 생애지도 기능을 통해 단순 파일 목록이 아니라 “내 시간이 어떻게 쌓였는지”를 조용하게 돌아볼 수 있게 만드는 것이 목표입니다.

## 주요 기능

- 로컬 폴더 또는 개별 파일을 추가해 사진, 영상, 음악, 일기, 채팅, 캘린더, 위치 기록을 날짜별로 정리합니다.
- 연도, 월, 일 단위 시간선과 생애지도 모드로 기록의 흐름을 볼 수 있습니다.
- 일 상세 화면에서 사진/영상 미리보기와 기록 종류별 카드로 필요한 기록만 열어볼 수 있습니다.
- 중요한 순간을 추가하고 생애지도와 시간선에서 은은하게 표시할 수 있습니다.
- 기억 검색과 필터로 일기, 채팅, 파일명, 캘린더 기록 등을 찾을 수 있습니다.
- Google Timeline과 사진 GPS 정보가 있으면 해당 날짜의 이동 지도를 확인할 수 있습니다.
- 설정에서 지원 형식, 파일 직접 추가, 데이터 상태, 사운드, 인트로, 키보드 단축키를 관리할 수 있습니다.

## 기본 조작

- `←` / `→`: 시간여행 구간, 월, 일 이동
- `↑`: 생애지도 전환
- `↓`: 시간여행 전환
- `Backspace`: 뒤로가기
- `Esc`: 열린 팝업 닫기
- 마우스 뒤로가기 버튼: 앱 내부 뒤로가기

입력창, 검색창, 메모 작성, 필터 입력 중에는 단축키가 동작하지 않습니다. 단축키는 설정의 `키보드 단축키` 섹션에서 변경하거나 기본값으로 복원할 수 있습니다.

## 지원 형식

- 사진: `jpg`, `jpeg`, `png`, `webp`, `gif`, `heic`
- 영상: `mp4`, `mov`, `avi`, `mkv`, `webm`
- 음악: `mp3`, `wav`, `flac`, `m4a`, `aac`, `ogg`
- 일기: `txt`, `pdf`, 일부 JSON 백업 형식
- 채팅: Discord HTML/TXT, 카카오톡 TXT
- 캘린더: `.ics`
- 위치 기록: Google Timeline JSON

## 실행 방법

```powershell
npm.cmd install
npm.cmd run tauri dev
```

빌드는 아래 명령으로 확인합니다.

```powershell
npm.cmd run build
```

Rust 테스트는 `src-tauri` 폴더에서 실행합니다.

```powershell
cargo test
```

PowerShell에서 `cargo`를 찾지 못하면 아래처럼 Cargo 경로를 추가한 뒤 다시 실행할 수 있습니다.

```powershell
$env:Path="$env:USERPROFILE\.cargo\bin;$env:Path"
```

## 지도 타일 설정

날짜별 이동 지도는 Jawg 타일을 사용할 수 있습니다.

- 다크 지도: `Jawg.Dark`
- 라이트 지도: `Jawg.Sunny`

프로젝트 루트에 `.env` 파일을 만들고 Jawg 토큰을 넣으면 적용됩니다.

```env
VITE_JAWG_ACCESS_TOKEN=your_jawg_access_token_here
```

실제 토큰은 커밋하지 마세요. `.env`와 `.env.local`은 Git에서 제외되어야 합니다. 토큰이 없으면 앱은 기본 fallback 지도 타일을 사용합니다.
