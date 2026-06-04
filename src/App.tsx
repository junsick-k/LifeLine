import {
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type SyntheticEvent,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open, save } from "@tauri-apps/plugin-dialog";
import L, { type LayerGroup, type Map as LeafletMap, type TileLayer } from "leaflet";
import "leaflet/dist/leaflet.css";

type ArchiveKind = "photo" | "video" | "diary" | "chat" | "text" | "music" | "calendar" | "location" | "other" | "unknown";
type TimelineMode = "year" | "month" | "day";
type TimelineView = "line" | "calendar";
type LifeViewMode = "travel" | "map";
type TransitionDirection = "forward" | "backward";
type TimelineHeatLevel = "empty" | "low" | "medium" | "high" | "peak";
type RecordIconId =
  | "photo"
  | "video"
  | "music"
  | "pdf"
  | "diary"
  | "text"
  | "calendar"
  | "location"
  | "kakao"
  | "discord"
  | "web"
  | "other"
  | "unknown";

type ArchiveItem = {
  name: string;
  path: string;
  source_path: string;
  kind: ArchiveKind;
  date: string;
  size: number;
  modified_ms: number;
  page: number | null;
  excerpt: string | null;
};

type ArchiveState = {
  folders: string[];
  items: ArchiveItem[];
};

type ScanLogEntry = {
  path: string;
  file_name: string;
  status: "recognized" | "unknown" | "failed" | string;
  reason: string;
  record_count: number;
  date: string;
  kind: ArchiveKind | "unknown" | string;
};

type ScanResult = {
  items: ArchiveItem[];
  log: ScanLogEntry[];
};

type ArchiveSearchHit = {
  item_path: string;
  source_path: string;
  matched_in: string;
  snippet: string;
};

type MapTimelinePoint = {
  latitude: number;
  longitude: number;
  time: string | null;
  label: string | null;
  activity_type: string | null;
  source: "timeline";
};

type MapPhotoPoint = {
  latitude: number;
  longitude: number;
  altitude: number | null;
  taken_at: string | null;
  file_name: string;
  source_path: string;
  item_path: string;
  source: "photo";
};

type DayLocationSummary = {
  timeline_point_count: number;
  place_count: number;
  photo_gps_count: number;
  first_time: string | null;
  last_time: string | null;
  distance_km: number | null;
};

type DayLocationMapData = {
  date: string;
  timeline_points: MapTimelinePoint[];
  photo_points: MapPhotoPoint[];
  summary: DayLocationSummary;
  warnings: string[];
};

type MapPhotoCluster = {
  latitude: number;
  longitude: number;
  photos: MapPhotoPoint[];
};

const MAP_PHOTO_CLUSTER_PRECISION = 4;
const MAP_PHOTO_MARKER_LIMIT = 160;
const MAP_PHOTO_PREVIEW_LIMIT = 16;

type DayOverviewSection = "map" | "flow" | "events" | "diary" | "records" | "media";
type DayOverviewChip = {
  id: string;
  label: string;
  countLabel: string;
  section: DayOverviewSection;
  kind?: ArchiveKind | "all";
};
type DayRecordNavCard = DayOverviewChip & {
  iconId: RecordIconId;
  priority: number;
};
type ArchiveSearchDateGroup = {
  date: string;
  hits: ArchiveSearchHit[];
  items: ArchiveItem[];
};

type LifeEventSearchHit = {
  event_id: string;
  date: string;
  title: string;
  matched_in: string;
  snippet: string;
};

type QuickSearchDateGroup = {
  date: string;
  hits: ArchiveSearchHit[];
  eventHits: LifeEventSearchHit[];
  items: ArchiveItem[];
};

type AppSettings = {
  soundEnabled: boolean;
  soundVolume: number;
  ambientEnabled: boolean;
  ambientVolume: number;
  introSoundEnabled: boolean;
  hoverSoundEnabled: boolean;
  showIntroOnLaunch: boolean;
  motionLevel: MotionLevel;
  lifeMapMilestonesEnabled: boolean;
  lifeMapRangeEnabled: boolean;
  lifeMapRangeTargetAge: number;
  freshnessHintMutedIds: string[];
  keyboardShortcuts: KeyboardShortcuts;
  diaryPatterns: string[];
  privacyModeEnabled: boolean;
};

type MotionLevel = "full" | "reduced" | "off";

type KeyboardShortcutAction =
  | "timelinePrev"
  | "timelineNext"
  | "switchLifeMap"
  | "switchTimeTravel"
  | "goBack"
  | "closeModal";

type KeyboardShortcuts = Record<KeyboardShortcutAction, string>;

type LifeMapMilestoneBasis = "age" | "date" | "year";
type LifeMapMilestoneKind = "age" | "school" | "adult" | "custom";

type LifeMapMilestoneConfig = {
  id: string;
  name: string;
  type: LifeMapMilestoneBasis;
  value: string;
  kind: LifeMapMilestoneKind;
  isDefault: boolean;
  isVisible: boolean;
  createdAt: string;
  updatedAt: string;
};

type BackupPayload = {
  version: number;
  exportedAt: string;
  archive: ArchiveState;
  profile: LifeProfile | null;
  events: LifeEvent[];
  eventCategories: BookmarkCategory[];
  settings: AppSettings;
  scanLog: ScanLogEntry[];
  recordTags: RecordTagMap;
  removedRecords: RemovedRecordBatch[];
  directImports?: DirectImportRecord[];
  lifeMilestones?: LifeMapMilestoneConfig[];
};

type RecordTagMap = Record<string, string[]>;

type RemovedRecordBatch = {
  id: string;
  removedAt: string;
  items: ArchiveItem[];
};

type DirectImportRecord = {
  id: string;
  addedAt: string;
  title: string;
  sourceType: "direct_add" | "calendar_ics" | "folder_scan";
  formatId: string;
  mode: "file" | "directory" | "calendar";
  sourcePaths: string[];
  itemPaths: string[];
  itemCount: number;
  addedCount: number;
  skippedCount: number;
  errorCount: number;
};

type DirectImportFileReport = {
  path: string;
  status: "pending" | "added" | "skipped" | "failed" | "unknown";
  addedCount: number;
  skippedCount: number;
  errorCount: number;
  message?: string;
};

type DirectImportProgress = {
  title: string;
  total: number;
  processed: number;
  currentPath: string;
  addedCount: number;
  skippedCount: number;
  errorCount: number;
  unknownCount?: number;
  recordRange?: { oldest: string | null; latest: string | null };
  importRecordId?: string;
  removedCount?: number;
  autoDismissAt?: number;
  isComplete: boolean;
  fileReports?: DirectImportFileReport[];
};

type DirectImportFlowState = "idle" | "waiting" | "added" | "unknown" | "duplicate" | "failed" | "removed" | "empty";

type ImportFreshnessItem = {
  id: string;
  label: string;
  count: number;
  oldest: string | null;
  latest: string | null;
  lastImportedAt: string | null;
  lastSource: string | null;
  recentAddedCount: number;
  unknownCount: number;
  format: SupportedFileFormat | "calendar" | "unknown" | null;
};

type DuplicateGroup = {
  key: string;
  name: string;
  size: number;
  items: ArchiveItem[];
};

type LifeStatsTarget = {
  type: "date" | "month" | "year";
  value: string;
};

type LifeStatsCard = {
  id: string;
  title: string;
  value: string;
  note: string;
  target: LifeStatsTarget | null;
  tone: "gold" | "blue" | "green" | "pink" | "muted";
};

type DeleteRequest = {
  items: ArchiveItem[];
};

type SupportedFileFormat = {
  id: string;
  title: string;
  description: string;
  extensions: string[];
  forcedKind?: ArchiveKind;
  allowDirectory?: boolean;
};

type ImportGuide = {
  title: string;
  summary: string;
  steps: string[];
  format: string;
  note?: string;
};

type MapTileStyle = "dark" | "light";
type MapTileConfig = {
  label: string;
  url: string;
  attribution: string;
  isFallback: boolean;
};

const previewUrlCache = new Map<string, string>();
const PREVIEW_URL_CACHE_LIMIT = 160;
const SOUND_PATHS = {
  introBirth: "/sounds/intro_birth.mp3",
  timelineClick: "/sounds/timeline_click.mp3",
  timelineSelect: "/sounds/timeline_select.mp3",
  timelineMove: "/sounds/timeline_move.mp3",
  hoverGlow: "/sounds/hover_glow.mp3",
  ambientSpace: "/sounds/ambient_space.mp3"
} as const;
const soundCooldowns = new Map<string, number>();
const activeSoundCounts = new Map<string, number>();
const JAWG_ACCESS_TOKEN = String(import.meta.env.VITE_JAWG_ACCESS_TOKEN ?? "").trim();
const MAP_TILE_STYLES: Record<
  MapTileStyle,
  {
    label: string;
    jawgStyle: "jawg-dark" | "jawg-sunny";
    fallbackUrl: string;
  }
> = {
  dark: {
    label: "다크 지도",
    jawgStyle: "jawg-dark",
    fallbackUrl: "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
  },
  light: {
    label: "라이트 지도",
    jawgStyle: "jawg-sunny",
    fallbackUrl: "https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png"
  }
};
const JAWG_ATTRIBUTION =
  '<a href="https://jawg.io" title="Tiles Courtesy of Jawg Maps" target="_blank">&copy; <b>Jawg</b>Maps</a> | <a href="https://www.openstreetmap.org/copyright" title="OpenStreetMap is open data licensed under ODbL" target="_blank">&copy; OpenStreetMap</a>';
const CARTO_FALLBACK_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>';

function getMapTileConfig(style: MapTileStyle): MapTileConfig {
  const tileStyle = MAP_TILE_STYLES[style];

  if (JAWG_ACCESS_TOKEN) {
    return {
      label: tileStyle.label,
      url: `https://tile.jawg.io/${tileStyle.jawgStyle}/{z}/{x}/{y}{r}.png?access-token=${encodeURIComponent(
        JAWG_ACCESS_TOKEN
      )}`,
      attribution: JAWG_ATTRIBUTION,
      isFallback: false
    };
  }

  return {
    label: tileStyle.label,
    url: tileStyle.fallbackUrl,
    attribution: CARTO_FALLBACK_ATTRIBUTION,
    isFallback: true
  };
}

type TimelinePoint = {
  id: string;
  label: string;
  sublabel: string;
  count: number;
  densityWeight: number;
  items: ArchiveItem[];
  position: number;
  side: "up" | "down";
  stemHeight: number;
  heatLevel: TimelineHeatLevel;
  hasDiary: boolean;
  kinds: ArchiveKind[];
  isUnknown?: boolean;
  isBirth?: boolean;
};

type ScanProgress = {
  processed: number;
  total: number;
  current_path: string;
};

type AnalysisProgress = {
  processed: number;
  total: number;
  current_path: string;
};

type ChatMessage = {
  author: string;
  time: string;
  content: string;
};

type DiaryDayContent = {
  content: string | null;
  page: number | null;
};

type InlineDiaryEntry = {
  item: ArchiveItem;
  content: string | null;
  page: number | null;
  isLoading: boolean;
  error: string | null;
};

type DrillTransition = {
  id: string;
  position: number;
};

type DateFilterMode = "all" | "this-year" | "recent-year" | "year" | "month" | "custom";

type ArchiveFilter = {
  kind: ArchiveKind | "all";
  detailTarget: string;
  detailTargets: string[];
  dateMode: DateFilterMode;
  year: string;
  month: string;
  startDate: string;
  endDate: string;
  searchQuery: string;
  searchItemPaths: string[];
};

type FilterPreset = {
  id: string;
  name: string;
  filter: ArchiveFilter;
  searchQuery: string;
  createdAt: string;
  updatedAt: string;
};

type HelpTourStep = {
  id: string;
  targetId: string;
  title: string;
  body: string;
};

type FilterDetailTargetOption = {
  key: string;
  label: string;
  platform: "kakao" | "discord";
  count: number;
};

type ActiveConditionChip = {
  id: string;
  label: string;
  type: "kind" | "target" | "date" | "filter-search" | "quick-search";
  targetKey?: string;
};

type LifeProfile = {
  name: string;
  birthDate: string;
};

type LifeMapMilestone = {
  id: string;
  date: string;
  label: string;
  description: string;
  kind: LifeMapMilestoneKind;
  config: LifeMapMilestoneConfig;
};

type LifeMapRange = {
  birthDate: string;
  todayDate: string;
  hundredDate: string;
  targetAge: number;
  nowPosition: number;
  progressPercent: number;
};

type AppIntroState = "setup" | "intro" | "ready";
type LifeEventScope = "major" | "minor";
type BackDestination = "home" | "today" | "stats" | "search";
type SettingsInitialSection = "supported-formats" | null;
type TimelineDragState = {
  pointerId: number;
  startX: number;
  startY: number;
};
type DroppedFileWithPath = File & {
  path?: string;
  webkitRelativePath?: string;
};

type FastImportBatch = {
  paths: string[];
  forcedKind?: ArchiveKind;
  label: string;
};

type BookmarkCategory = {
  id: string;
  name: string;
  color: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
};

type LifeEvent = {
  id: string;
  date: string;
  title: string;
  description: string;
  importance: number;
  scope?: LifeEventScope;
  categoryId?: string;
  createdAt: string;
};

const DRILL_DURATION_MS = 360;
const DIARY_PENDING_EXCERPT = "Diary analysis pending.";
const LIFE_PROFILE_STORAGE_KEY = "lifeline-profile";
const LIFE_EVENTS_STORAGE_KEY = "lifeline-events";
const LIFE_EVENT_CATEGORIES_STORAGE_KEY = "lifeline-event-categories";
const LIFE_SETTINGS_STORAGE_KEY = "lifeline-settings";
const LIFE_SCAN_LOG_STORAGE_KEY = "lifeline-scan-log";
const LIFE_RECORD_TAGS_STORAGE_KEY = "lifeline-record-tags";
const LIFE_REMOVED_RECORDS_STORAGE_KEY = "lifeline-removed-records";
const LIFE_DIRECT_IMPORTS_STORAGE_KEY = "lifeline-direct-imports";
const LIFE_MAP_MILESTONES_STORAGE_KEY = "lifeline-map-milestones";
const LIFE_FILTER_STORAGE_KEY = "lifeline-active-filter";
const LIFE_FILTER_PRESETS_STORAGE_KEY = "lifeline-filter-presets";
const INTRO_DURATION_MS = 11200;
const DEFAULT_DIARY_PATTERNS = ["diary", "journal", "haema", "일기", "yyyy-mm", "yyyymm", "yy-mm-dd"];
const DEFAULT_BOOKMARK_CATEGORY_ID = "other";
const TIMELINE_TRAVEL_POINTS_PER_PAGE = 10;
const TIMELINE_TRAVEL_SAFE_START = 20;
const TIMELINE_TRAVEL_SAFE_END = 80;
const TIMELINE_DRAG_THRESHOLD_PX = 72;
const TIMELINE_DRAG_VISUAL_LIMIT_PX = 120;
const TIMELINE_DRAG_EDGE_LIMIT_PX = 34;
const TIMELINE_DRAG_EDGE_RESISTANCE = 0.22;
const TIMELINE_DRAG_OVER_THRESHOLD_RESISTANCE = 0.45;

function getTimelineEraNote(page: number) {
  if (page <= 0) {
    return {
      title: "유년기",
      body: "0세부터 10세까지 · 처음의 기억들이 조용히 남아 있는 시간"
    };
  }

  const decade = page * 10;
  if (decade >= 60) {
    return {
      title: "60대 이후",
      body: "시간의 무게가 부드럽게 쌓이는 시기"
    };
  }

  const eraBodies: Record<number, string> = {
    10: "많은 것이 처음이었던 시간",
    20: "삶이 빠르게 넓어지던 시간",
    30: "선택들이 조금씩 모양을 갖추는 시간",
    40: "지나온 시간의 결이 깊어지는 시기",
    50: "오래 남은 것들이 더 선명해지는 시기"
  };

  return {
    title: `${decade}대`,
    body: eraBodies[decade] ?? "시간의 결이 이어지는 시기"
  };
}

const DEFAULT_BOOKMARK_CATEGORIES: BookmarkCategory[] = [
  {
    id: "meeting",
    name: "만남",
    color: "#e7b870",
    isDefault: true,
    createdAt: "system",
    updatedAt: "system"
  },
  {
    id: "travel",
    name: "여행",
    color: "#6bc8b4",
    isDefault: true,
    createdAt: "system",
    updatedAt: "system"
  },
  {
    id: "school",
    name: "입학/졸업",
    color: "#7fa8df",
    isDefault: true,
    createdAt: "system",
    updatedAt: "system"
  },
  {
    id: "anniversary",
    name: "기념일",
    color: "#e7a9ba",
    isDefault: true,
    createdAt: "system",
    updatedAt: "system"
  },
  {
    id: DEFAULT_BOOKMARK_CATEGORY_ID,
    name: "기타",
    color: "#a8a89d",
    isDefault: true,
    createdAt: "system",
    updatedAt: "system"
  }
];

const DEFAULT_SETTINGS: AppSettings = {
  soundEnabled: true,
  soundVolume: 0.32,
  ambientEnabled: false,
  ambientVolume: 0.18,
  introSoundEnabled: true,
  hoverSoundEnabled: true,
  showIntroOnLaunch: true,
  motionLevel: "full",
  lifeMapMilestonesEnabled: true,
  lifeMapRangeEnabled: false,
  lifeMapRangeTargetAge: 100,
  freshnessHintMutedIds: [],
  keyboardShortcuts: {
    timelinePrev: "ArrowLeft",
    timelineNext: "ArrowRight",
    switchLifeMap: "ArrowUp",
    switchTimeTravel: "ArrowDown",
    goBack: "Backspace",
    closeModal: "Escape"
  },
  diaryPatterns: DEFAULT_DIARY_PATTERNS,
  privacyModeEnabled: false
};

const KEYBOARD_SHORTCUT_LABELS: Record<KeyboardShortcutAction, string> = {
  timelinePrev: "시간선 왼쪽 이동",
  timelineNext: "시간선 오른쪽 이동",
  switchLifeMap: "생애지도 전환",
  switchTimeTravel: "시간여행 전환",
  goBack: "뒤로가기",
  closeModal: "팝업 닫기"
};

const KEYBOARD_SHORTCUT_ORDER: KeyboardShortcutAction[] = [
  "timelinePrev",
  "timelineNext",
  "switchLifeMap",
  "switchTimeTravel",
  "goBack",
  "closeModal"
];

const DEFAULT_LIFE_MAP_MILESTONES: LifeMapMilestoneConfig[] = [
  { id: "age-10", name: "10살", type: "age", value: "10", kind: "age", isDefault: true, isVisible: true, createdAt: "system", updatedAt: "system" },
  { id: "age-20", name: "20살", type: "age", value: "20", kind: "age", isDefault: true, isVisible: true, createdAt: "system", updatedAt: "system" },
  { id: "age-30", name: "30살", type: "age", value: "30", kind: "age", isDefault: true, isVisible: true, createdAt: "system", updatedAt: "system" },
  { id: "age-40", name: "40살", type: "age", value: "40", kind: "age", isDefault: true, isVisible: true, createdAt: "system", updatedAt: "system" },
  { id: "age-50", name: "50살", type: "age", value: "50", kind: "age", isDefault: true, isVisible: true, createdAt: "system", updatedAt: "system" },
  { id: "age-60", name: "60살", type: "age", value: "60", kind: "age", isDefault: true, isVisible: true, createdAt: "system", updatedAt: "system" },
  { id: "school-kindergarten", name: "유치원 입학 무렵", type: "age", value: "4", kind: "school", isDefault: true, isVisible: true, createdAt: "system", updatedAt: "system" },
  { id: "school-elementary", name: "초등학교 입학 무렵", type: "age", value: "7", kind: "school", isDefault: true, isVisible: true, createdAt: "system", updatedAt: "system" },
  { id: "school-middle", name: "중학교 입학 무렵", type: "age", value: "13", kind: "school", isDefault: true, isVisible: true, createdAt: "system", updatedAt: "system" },
  { id: "school-high", name: "고등학교 입학 무렵", type: "age", value: "16", kind: "school", isDefault: true, isVisible: true, createdAt: "system", updatedAt: "system" },
  { id: "adult", name: "성인이 된 무렵", type: "age", value: "19", kind: "adult", isDefault: true, isVisible: true, createdAt: "system", updatedAt: "system" }
];

const SUPPORTED_FILE_FORMATS: SupportedFileFormat[] = [
  {
    id: "photo",
    title: "사진",
    description: "JPG, JPEG, PNG, WEBP, GIF, HEIC 사진을 날짜 기준으로 추가합니다.",
    extensions: ["jpg", "jpeg", "png", "webp", "gif", "heic"],
    forcedKind: "photo"
  },
  {
    id: "video",
    title: "영상",
    description: "MP4, MOV, AVI, MKV, WEBM 영상을 날짜 기준으로 추가합니다.",
    extensions: ["mp4", "mov", "avi", "mkv", "webm"],
    forcedKind: "video"
  },
  {
    id: "music",
    title: "음악",
    description: "MP3, WAV, FLAC, M4A, AAC, OGG 음악 파일을 추가합니다.",
    extensions: ["mp3", "wav", "flac", "m4a", "aac", "ogg"],
    forcedKind: "music"
  },
  {
    id: "google-timeline",
    title: "Google Timeline",
    description: "Google Timeline JSON 위치 기록을 날짜별 이동 기록으로 추가합니다.",
    extensions: ["json"],
    forcedKind: "location"
  },
  {
    id: "pdf-diary",
    title: "PDF 형식의 일기",
    description: "월별/일별 PDF 일기를 일기 기록으로 추가하고, 가능하면 날짜별로 나눕니다.",
    extensions: ["pdf"],
    forcedKind: "diary"
  },
  {
    id: "text-diary",
    title: "TXT/JSON 형식의 일기",
    description: "Haema 백업 JSON, 날짜 제목이 들어간 TXT 일기를 날짜별 일기 기록으로 추가합니다.",
    extensions: ["txt", "json"],
    forcedKind: "diary"
  },
  {
    id: "discord-chat",
    title: "Discord/채팅 기록",
    description: "Discord HTML, TXT, CSV 채팅 백업을 날짜별 채팅 기록으로 추가합니다.",
    extensions: ["html", "htm", "txt", "csv"],
    forcedKind: "chat"
  },
  {
    id: "kakaotalk-chat",
    title: "카카오톡 TXT 채팅",
    description: "Kakaotalk_Chat 폴더 또는 Talk_*.txt 대화 내용을 날짜별 채팅 기록으로 추가합니다.",
    extensions: ["txt"],
    forcedKind: "chat",
    allowDirectory: true
  },
  {
    id: "text",
    title: "일반 텍스트",
    description: "분류가 애매한 TXT 파일을 텍스트 기록으로 직접 추가합니다.",
    extensions: ["txt"],
    forcedKind: "text"
  }
];

const IMPORT_GUIDES: Record<string, ImportGuide> = {
  calendar: {
    title: "네이버 캘린더 가져오는 법",
    summary: "네이버 캘린더에서 내보낸 .ics 파일을 LifeLine 일정 기록으로 불러옵니다.",
    steps: [
      "네이버 캘린더 웹페이지에 들어갑니다.",
      "설정 또는 캘린더 관리에서 내보내기/백업 메뉴를 찾습니다.",
      "캘린더를 .ics 파일로 저장합니다.",
      "LifeLine 설정의 네이버 캘린더에서 파일 추가를 눌러 .ics 파일을 선택합니다."
    ],
    format: "지원 형식: .ics",
    note: "네이버 UI가 바뀔 수 있어서 메뉴 이름은 조금 다를 수 있습니다. 핵심은 .ics 일정 백업 파일입니다."
  },
  photo: {
    title: "사진 가져오는 법",
    summary: "사진 파일의 파일명, EXIF 촬영일, 수정일 등을 기준으로 날짜를 잡습니다.",
    steps: [
      "사진이 들어있는 폴더를 메인 기록 추가에서 스캔하거나, 여기서 파일 추가로 직접 선택합니다.",
      "카카오톡/아이폰/카메라 사진처럼 파일명에 날짜가 있으면 우선 사용합니다.",
      "파일명에 날짜가 없으면 가능한 경우 EXIF 촬영일을 확인합니다."
    ],
    format: "지원 형식: JPG, JPEG, PNG, WEBP, GIF, HEIC",
    note: "HEIC는 미리보기가 안 될 수 있지만 원본 열기는 가능합니다."
  },
  video: {
    title: "영상 가져오는 법",
    summary: "영상 파일명 또는 가능한 메타데이터로 날짜를 잡고, 상세 화면에서 재생/원본 열기를 제공합니다.",
    steps: [
      "영상이 있는 폴더를 메인 기록 추가에서 스캔하거나, 여기서 파일 추가로 직접 선택합니다.",
      "파일명에 날짜가 있으면 가장 안정적으로 분류됩니다.",
      "브라우저에서 바로 재생이 어려운 형식은 원본 열기로 확인합니다."
    ],
    format: "지원 형식: MP4, MOV, AVI, MKV, WEBM"
  },
  music: {
    title: "음악 가져오는 법",
    summary: "음악 파일을 날짜 기준 기록으로 넣고 상세 화면에서 바로 재생합니다.",
    steps: [
      "음악 파일이 있는 폴더를 스캔하거나 파일 추가로 직접 선택합니다.",
      "날짜가 파일명에 있으면 해당 날짜로 들어갑니다.",
      "날짜를 찾지 못하면 미확인 파일에서 직접 날짜를 지정할 수 있습니다."
    ],
    format: "지원 형식: MP3, WAV, FLAC, M4A, AAC, OGG"
  },
  "google-timeline": {
    title: "Google Timeline 가져오는 법",
    summary: "Google에서 내보낸 Timeline JSON을 날짜별 위치 기록으로 불러옵니다.",
    steps: [
      "Google Takeout에서 위치 기록 또는 Timeline 데이터를 내보냅니다.",
      "내보낸 압축 파일 안에서 Timeline 또는 Location History 관련 JSON 파일을 찾습니다.",
      "LifeLine 설정의 지원 형식에서 Google Timeline 파일 추가를 눌러 JSON을 선택합니다.",
      "날짜 상세 화면에서 지도 보기를 누르면 이동 좌표와 사진 GPS가 함께 표시됩니다."
    ],
    format: "지원 형식: Google Timeline JSON",
    note: "좌표는 로컬에서만 읽고, 외부 위치 API에는 보내지 않습니다. 지도 타일만 OpenStreetMap에서 로드합니다."
  },
  "pdf-diary": {
    title: "PDF 형식의 일기 가져오는 법",
    summary: "월별 또는 일별 PDF 일기를 날짜별 일기 기록으로 나눠 넣습니다.",
    steps: [
      "PDF 파일명에 연월 정보가 들어가면 좋습니다. 예: 2026-04.pdf, 202604_일기.pdf",
      "PDF 안에 2026-04-01, 4월 1일, 1일 같은 날짜 표시가 있으면 날짜별로 분리합니다.",
      "월별 PDF 하나에 1일부터 말일까지 들어있는 구조를 우선 지원합니다.",
      "스캔본 PDF처럼 텍스트 추출이 안 되는 파일은 앱 안에서 원본 PDF 보기로 확인합니다."
    ],
    format: "지원 형식: .pdf",
    note: "가장 안정적인 형태는 파일명에 연월이 있고, 본문에 각 날짜 제목이 있는 PDF입니다."
  },
  "text-diary": {
    title: "TXT/JSON 일기 가져오는 법",
    summary: "Haema 백업 JSON 또는 날짜 제목이 들어간 TXT 일기를 날짜별 기록으로 나눕니다.",
    steps: [
      "Haema 백업처럼 journals 배열과 date/content가 있는 JSON 또는 TXT 안 JSON을 지원합니다.",
      "TXT는 2023 07 30, 2023-07-30, 22.10.05 같은 날짜 제목이 있어야 날짜별로 나눌 수 있습니다.",
      "설정의 일기 파일명 패턴에 haema, journal, 일기 같은 이름이 포함되면 일기로 분류됩니다.",
      "파일명이 애매하면 미확인으로 갈 수 있으니, 일기 파일명 패턴을 추가해 주세요."
    ],
    format: "지원 형식: TXT, JSON"
  },
  "discord-chat": {
    title: "Discord 채팅 기록 가져오는 법",
    summary: "DiscordChatExporter로 내보낸 HTML/TXT/CSV 채팅을 날짜별 채팅 기록으로 분리합니다.",
    steps: [
      "DiscordChatExporter 같은 도구로 원하는 DM 또는 채널 대화를 내보냅니다.",
      "가능하면 HTML 형식으로 저장하면 작성자/시간/내용 파싱이 가장 안정적입니다.",
      "파일명이 Direct Messages - 이름 형태면 LifeLine에서 상대 이름을 보기 좋게 표시합니다.",
      "메인 경로 스캔에 넣거나, 여기서 파일 추가로 직접 선택합니다."
    ],
    format: "지원 형식: HTML, HTM, TXT, CSV",
    note: "같은 채팅을 여러 형식으로 동시에 넣으면 중복 의심으로 묶일 수 있습니다."
  },
  "kakaotalk-chat": {
    title: "카카오톡 TXT 채팅 가져오는 법",
    summary: "카카오톡에서 내보낸 TXT 대화 폴더를 날짜별 채팅 기록으로 분리합니다.",
    steps: [
      "카카오톡에서 대화방 설정으로 들어가 대화 내용 내보내기를 선택합니다.",
      "텍스트 메시지만 저장 또는 모든 메시지 도큐멘트로 저장하기 중 TXT가 포함된 방식을 사용합니다.",
      "저장된 폴더 이름은 보통 Kakaotalk_Chat_채팅방이름 형태입니다.",
      "폴더 안에는 Talk_2026.5.7 00_30-1.txt 같은 파일이 여러 개 생길 수 있습니다.",
      "메인 경로 스캔에 그 폴더가 포함되면 자동 인식되고, 설정에서는 폴더 추가로 직접 넣을 수도 있습니다."
    ],
    format: "지원 형식: TXT",
    note: "LifeLine은 저장한 날짜가 아니라 메시지 줄의 실제 날짜를 기준으로 기록을 나눕니다."
  },
  text: {
    title: "일반 텍스트 가져오는 법",
    summary: "일기나 채팅으로 분류하지 않을 TXT를 일반 텍스트 기록으로 직접 추가합니다.",
    steps: [
      "날짜가 파일명에 있으면 해당 날짜 기록으로 들어갑니다.",
      "날짜가 없으면 미확인 파일로 들어가며 나중에 직접 날짜를 지정할 수 있습니다.",
      "일기/채팅으로 자동 분류되면 각각의 전용 버튼을 사용해 주세요."
    ],
    format: "지원 형식: TXT"
  }
};

const KIND_LABEL: Record<ArchiveKind, string> = {
  photo: "사진",
  video: "영상",
  diary: "일기",
  chat: "채팅",
  text: "텍스트",
  music: "음악",
  calendar: "일정",
  location: "위치",
  other: "기타",
  unknown: "미확인"
};

const RECORD_DENSITY_BASE_WEIGHTS: Record<ArchiveKind, number> = {
  photo: 1,
  video: 1.8,
  diary: 7,
  chat: 2.4,
  text: 2.2,
  music: 0.16,
  calendar: 2.6,
  location: 0.2,
  other: 0.7,
  unknown: 0.25
};

const RECORD_ICON_REGISTRY: Record<
  RecordIconId,
  {
    label: string;
    glyph: string;
    assetPath?: string;
  }
> = {
  photo: { label: "사진", glyph: "▧", assetPath: "/icons/사진.png" },
  video: { label: "영상", glyph: "▶" },
  music: { label: "음악", glyph: "♪" },
  pdf: { label: "PDF", glyph: "P" },
  diary: { label: "일기", glyph: "✎", assetPath: "/icons/일기.png" },
  text: { label: "문서", glyph: "T" },
  calendar: { label: "일정", glyph: "◇", assetPath: "/icons/네이버캘린더.png" },
  location: { label: "위치", glyph: "⌖", assetPath: "/icons/지도.png" },
  kakao: { label: "카카오톡", glyph: "K", assetPath: "/icons/Kakaotalk.ico" },
  discord: { label: "Discord", glyph: "D", assetPath: "/icons/Discord.ico" },
  web: { label: "웹 기록", glyph: "◎" },
  other: { label: "기타", glyph: "•" },
  unknown: { label: "미확인", glyph: "?" }
};

const BUTTON_ICON_PATHS = {
  addRecord: "/icons/button-add-record.png",
  back: "/icons/button-back.png",
  filter: "/icons/button-filter.png",
  importantDay: "/icons/button-important-day.png",
  stats: "/icons/button-stats.png",
  unknownFile: "/icons/button-unknown-file.png"
} as const;

const EMPTY_FILTER: ArchiveFilter = {
  kind: "all",
  detailTarget: "",
  detailTargets: [],
  dateMode: "all",
  year: "",
  month: "",
  startDate: "",
  endDate: "",
  searchQuery: "",
  searchItemPaths: []
};

const HELP_TOUR_STEPS: HelpTourStep[] = [
  {
    id: "intro",
    targetId: "app-title",
    title: "LifeLine",
    body: "사진, 일기, 채팅, 영상, 위치 기록을 날짜별로 모아 내 시간이 어떻게 쌓였는지 보는 개인 생애 아카이브입니다."
  },
  {
    id: "time-travel",
    targetId: "life-view-switch",
    title: "시간여행",
    body: "기록이 남아 있는 시간을 따라 연도, 월, 일 단위로 들어가 보는 화면입니다. 좌우 이동으로 이전과 다음 구간을 볼 수 있습니다."
  },
  {
    id: "life-map",
    targetId: "life-map-button",
    title: "생애지도",
    body: "내 삶 전체의 흐름을 멀리서 보고, 기록이 많았던 시기를 빛의 밀도로 확인하는 화면입니다."
  },
  {
    id: "search",
    targetId: "memory-search",
    title: "기억 검색",
    body: "특정 단어, 사람, 파일명을 입력하면 그 말이 남아 있는 날짜를 빠르게 찾아볼 수 있습니다."
  },
  {
    id: "filter",
    targetId: "filter-button",
    title: "필터",
    body: "기록 종류, 날짜, 대화 상대 같은 조건을 조합해 원하는 기록이 있는 시간만 더 또렷하게 볼 수 있습니다."
  },
  {
    id: "stats",
    targetId: "stats-button",
    title: "흔적",
    body: "가장 기록이 많았던 날, 사진이 많이 남은 시기처럼 내 기록의 특징을 조용히 모아 보여줍니다."
  },
  {
    id: "event",
    targetId: "event-add-button",
    title: "중요한 날 추가",
    body: "직접 기억하고 싶은 날을 북마크처럼 표시합니다. 날짜 상세와 생애지도에서 특별한 흔적으로 남습니다."
  },
  {
    id: "path",
    targetId: "path-settings",
    title: "기록 추가",
    body: "사진, 일기, 채팅, 캘린더 같은 기록 파일을 가져올 위치를 설정하고 LifeLine에 반영합니다."
  },
  {
    id: "settings",
    targetId: "settings-button",
    title: "설정",
    body: "사운드, 단축키, 개인정보 모드, 생애지도 옵션과 데이터 관리 기능을 조정하는 공간입니다."
  },
  {
    id: "timeline",
    targetId: "timeline-area",
    title: "점과 빛의 의미",
    body: "밝은 금빛 점은 기록이 많이 남아 있는 시기, 흐린 점은 조용한 시기를 뜻합니다. 작은 색 점과 glow는 기록 종류와 밀도를 은은하게 보여줍니다."
  },
  {
    id: "today",
    targetId: "today-memory",
    title: "오늘의 기억",
    body: "오늘과 같은 날짜에 남아 있던 지난 기록을 조용히 꺼내봅니다."
  },
  {
    id: "unknown",
    targetId: "unknown-files",
    title: "미확인 파일",
    body: "날짜를 찾지 못한 파일을 확인하고 직접 정리합니다."
  }
];

function App() {
  const [profile, setProfile] = useState<LifeProfile | null>(() => loadLifeProfile());
  const [introState, setIntroState] = useState<AppIntroState>(() =>
    loadLifeProfile() ? (loadAppSettings().showIntroOnLaunch ? "intro" : "ready") : "setup"
  );
  const [scanPath, setScanPath] = useState("");
  const [items, setItems] = useState<ArchiveItem[]>([]);
  const [scannedFolders, setScannedFolders] = useState<string[]>([]);
  const [mode, setMode] = useState<TimelineMode>("year");
  const [timelineView, setTimelineView] = useState<TimelineView>("line");
  const [lifeViewMode, setLifeViewMode] = useState<LifeViewMode>("travel");
  const [timelineTravelPage, setTimelineTravelPage] = useState(0);
  const [selectedYear, setSelectedYear] = useState<string | null>(null);
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  const [selectedPoint, setSelectedPoint] = useState<TimelinePoint | null>(null);
  const [backDestination, setBackDestination] = useState<BackDestination | null>(null);
  const [status, setStatus] = useState("");
  const [startupNotice, setStartupNotice] = useState("");
  const [isScanning, setIsScanning] = useState(false);
  const [isPathPanelOpen, setIsPathPanelOpen] = useState(false);
  const [isPathDropActive, setIsPathDropActive] = useState(false);
  const [droppedRecordPaths, setDroppedRecordPaths] = useState<string[]>([]);
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null);
  const [analysisProgress, setAnalysisProgress] = useState<AnalysisProgress | null>(null);
  const [transitionDirection, setTransitionDirection] = useState<TransitionDirection>("forward");
  const [drillTransition, setDrillTransition] = useState<DrillTransition | null>(null);
  const [filter, setFilter] = useState<ArchiveFilter>(() => loadArchiveFilter());
  const [filterPresets, setFilterPresets] = useState<FilterPreset[]>(() => loadFilterPresets());
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [isEventPanelOpen, setIsEventPanelOpen] = useState(false);
  const [isStatsOpen, setIsStatsOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isSupportedFormatsOpen, setIsSupportedFormatsOpen] = useState(false);
  const [selectedSupportedFormatId, setSelectedSupportedFormatId] = useState("photo");
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const [isTodayMemoriesOpen, setIsTodayMemoriesOpen] = useState(false);
  const [isUnknownFilesOpen, setIsUnknownFilesOpen] = useState(false);
  const [isDayDetailCardOpen, setIsDayDetailCardOpen] = useState(false);
  const [deleteRequest, setDeleteRequest] = useState<DeleteRequest | null>(null);
  const [lifeEvents, setLifeEvents] = useState<LifeEvent[]>(() => loadLifeEvents());
  const [eventCategories, setEventCategories] = useState<BookmarkCategory[]>(() => loadBookmarkCategories());
  const [settings, setSettings] = useState<AppSettings>(() => loadAppSettings());
  const [todayDate] = useState(() => toDateInputValue(new Date()));
  const [scanLog, setScanLog] = useState<ScanLogEntry[]>(() => loadScanLog());
  const [recordTags, setRecordTags] = useState<RecordTagMap>(() => loadRecordTags());
  const [removedRecords, setRemovedRecords] = useState<RemovedRecordBatch[]>(() => loadRemovedRecords());
  const [directImports, setDirectImports] = useState<DirectImportRecord[]>(() => loadDirectImports());
  const [lifeMilestones, setLifeMilestones] = useState<LifeMapMilestoneConfig[]>(() => loadLifeMapMilestones());
  const [directImportProgress, setDirectImportProgress] = useState<DirectImportProgress | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchHits, setSearchHits] = useState<ArchiveSearchHit[]>([]);
  const [isSearchLoading, setIsSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [quickSearchQuery, setQuickSearchQuery] = useState("");
  const [quickSearchHits, setQuickSearchHits] = useState<ArchiveSearchHit[]>([]);
  const [quickSearchEventHits, setQuickSearchEventHits] = useState<LifeEventSearchHit[]>([]);
  const [isQuickSearchFocused, setIsQuickSearchFocused] = useState(false);
  const [isQuickSearchLoading, setIsQuickSearchLoading] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [introBirthOffset, setIntroBirthOffset] = useState({ x: 0, y: 0 });
  const pathControlRef = useRef<HTMLDivElement | null>(null);
  const birthSignalRef = useRef<HTMLButtonElement | null>(null);
  const drillTimer = useRef<number | null>(null);
  const introTimer = useRef<number | null>(null);
  const introBirthAudioRef = useRef<HTMLAudioElement | null>(null);
  const introBirthPreloadRef = useRef<HTMLAudioElement | null>(null);
  const pendingIntroSoundRetryRef = useRef(false);
  const ambientAudioRef = useRef<HTMLAudioElement | null>(null);
  const analysisRunRef = useRef(0);
  const scannedFoldersRef = useRef<string[]>([]);
  const settingsRef = useRef(settings);
  const lastHoverSoundTargetRef = useRef<Element | null>(null);
  const lastHoverSoundAtRef = useRef(0);
  const timelineReturnPageRef = useRef(0);
  const timelineDragRef = useRef<TimelineDragState | null>(null);
  const [isTimelineDragging, setIsTimelineDragging] = useState(false);
  const [timelineDragOffset, setTimelineDragOffset] = useState(0);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    document.body.classList.toggle("privacy-mode", settings.privacyModeEnabled);
    return () => document.body.classList.remove("privacy-mode");
  }, [settings.privacyModeEnabled]);

  useEffect(() => {
    if (settings.soundEnabled && settings.introSoundEnabled) return;

    pendingIntroSoundRetryRef.current = false;
    fadeOutAudioElement(introBirthAudioRef.current, 900);
    introBirthAudioRef.current = null;
  }, [settings.introSoundEnabled, settings.soundEnabled]);

  useEffect(() => {
    if (!settings.soundEnabled || !settings.introSoundEnabled) {
      introBirthPreloadRef.current = null;
      return;
    }

    const introAudio = new Audio(SOUND_PATHS.introBirth);
    introAudio.preload = "auto";
    introAudio.load();
    introBirthPreloadRef.current = introAudio;
  }, [settings.introSoundEnabled, settings.soundEnabled]);

  function trackIntroBirthAudio(introAudio: HTMLAudioElement | null) {
    introBirthAudioRef.current = introAudio;
    if (!introAudio) return;

    const cleanupIntroAudio = () => {
      if (introBirthAudioRef.current === introAudio) {
        introBirthAudioRef.current = null;
      }
    };

    introAudio.addEventListener("ended", cleanupIntroAudio, { once: true });
    introAudio.addEventListener("error", cleanupIntroAudio, { once: true });
  }

  function playIntroBirthSound(cooldownMs = 1200) {
    if (!settingsRef.current.soundEnabled || !settingsRef.current.introSoundEnabled) return;

    stopAudioElement(introBirthAudioRef.current);
    const introAudio = playSound(SOUND_PATHS.introBirth, settingsRef.current.soundVolume * 0.42, {
      cooldownMs,
      restart: true,
      onPlayBlocked: () => {
        pendingIntroSoundRetryRef.current = true;
      },
      onPlayStarted: () => {
        pendingIntroSoundRetryRef.current = false;
      }
    });
    trackIntroBirthAudio(introAudio);
  }

  useEffect(() => {
    if (introState !== "intro") return;

    if (settings.soundEnabled && settings.introSoundEnabled) {
      playIntroBirthSound();
    }

    introTimer.current = window.setTimeout(() => {
      finishIntro();
      introTimer.current = null;
    }, INTRO_DURATION_MS);

    return () => {
      if (introTimer.current) {
        window.clearTimeout(introTimer.current);
        introTimer.current = null;
      }
    };
  }, [introState, settings.introSoundEnabled, settings.soundEnabled, settings.soundVolume]);

  useEffect(() => {
    if (introState !== "intro") return;

    function retryIntroSoundAfterGesture() {
      if (!pendingIntroSoundRetryRef.current) return;
      pendingIntroSoundRetryRef.current = false;
      playIntroBirthSound(0);
    }

    window.addEventListener("pointerdown", retryIntroSoundAfterGesture, { capture: true });
    window.addEventListener("keydown", retryIntroSoundAfterGesture, { capture: true });

    return () => {
      window.removeEventListener("pointerdown", retryIntroSoundAfterGesture, { capture: true });
      window.removeEventListener("keydown", retryIntroSoundAfterGesture, { capture: true });
    };
  }, [introState]);

  useEffect(() => {
    function updateViewportWidth() {
      setViewportWidth(window.innerWidth);
    }

    window.addEventListener("resize", updateViewportWidth);

    return () => {
      window.removeEventListener("resize", updateViewportWidth);
    };
  }, []);

  useEffect(() => {
    if (introState !== "intro") return;

    function measureBirthSignal() {
      const rect = birthSignalRef.current?.getBoundingClientRect();
      if (!rect) return;

      setIntroBirthOffset({
        x: rect.left + rect.width / 2 - window.innerWidth / 2,
        y: rect.top + rect.height / 2 - window.innerHeight / 2
      });
    }

    const animationFrame = window.requestAnimationFrame(measureBirthSignal);
    window.addEventListener("resize", measureBirthSignal);

    return () => {
      window.cancelAnimationFrame(animationFrame);
      window.removeEventListener("resize", measureBirthSignal);
    };
  }, [introState, mode, selectedMonth, selectedYear, viewportWidth]);

  useEffect(() => {
    const unlisten = listen<ScanProgress>("scan-progress", (event) => {
      setScanProgress(event.payload);
      setDirectImportProgress((currentProgress) =>
        currentProgress && !currentProgress.isComplete
          ? {
              ...currentProgress,
              total: event.payload.total,
              processed: event.payload.processed,
              currentPath: event.payload.current_path
            }
          : currentProgress
      );
    });

    return () => {
      unlisten.then((dispose) => dispose());
    };
  }, []);

  useEffect(() => {
    let isAlive = true;

    invoke<ArchiveState>("load_archive_state")
      .then((state) => {
        if (!isAlive) return;
        const dedupedItems = dedupeArchiveItems(state.items);
        setItems(dedupedItems);
        setScannedFolders(state.folders);
        if (state.items.length !== dedupedItems.length) {
          persistArchiveState(state.folders, dedupedItems);
        }
        if (dedupedItems.length > 0) {
          setStartupNotice(`${dedupedItems.length.toLocaleString()}개의 저장된 기록을 불러왔습니다.`);
          window.setTimeout(() => {
            if (isAlive) setStartupNotice("");
          }, 3000);
        }
      })
      .catch(() => {
        // Empty or unreadable local state should not block using the app.
      });

    return () => {
      isAlive = false;
    };
  }, []);

  useEffect(() => {
    return () => {
      if (drillTimer.current) {
        window.clearTimeout(drillTimer.current);
      }
    };
  }, []);

  useEffect(() => {
    scannedFoldersRef.current = scannedFolders;
  }, [scannedFolders]);

  useEffect(() => {
    saveLifeEvents(lifeEvents);
  }, [lifeEvents]);

  useEffect(() => {
    saveBookmarkCategories(eventCategories);
  }, [eventCategories]);

  useEffect(() => {
    saveAppSettings(settings);
  }, [settings]);

  useEffect(() => {
    saveArchiveFilter(filter);
  }, [filter]);

  useEffect(() => {
    saveFilterPresets(filterPresets);
  }, [filterPresets]);

  useEffect(() => {
    saveScanLog(scanLog);
  }, [scanLog]);

  useEffect(() => {
    function handlePointerDown(event: PointerEvent) {
      const target = event.target as HTMLElement | null;
      if (!target) return;

      if (target.closest(".time-signal, .life-map-star, .event-branch-text, .life-map-event, .timeline-travel-controls button")) {
        return;
      }

      if (target.closest("button, [role='button'], input, select")) {
        playConfiguredSound(settingsRef.current, SOUND_PATHS.timelineClick, 0.3, { cooldownMs: 80 });
      }
    }

    function handlePointerOver(event: PointerEvent) {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      const hoverTarget = target.closest(
        ".time-signal:not(:disabled), .life-map-star:not(:disabled), .life-map-event"
      );
      if (!hoverTarget) return;

      const now = Date.now();
      const isSameHoverTarget = lastHoverSoundTargetRef.current === hoverTarget;
      if (isSameHoverTarget && now - lastHoverSoundAtRef.current < 800) return;
      if (!isSameHoverTarget && now - lastHoverSoundAtRef.current < 90) return;

      lastHoverSoundTargetRef.current = hoverTarget;
      lastHoverSoundAtRef.current = now;
      playConfiguredSound(settingsRef.current, SOUND_PATHS.hoverGlow, 0.16, {
        cooldownMs: 60,
        maxConcurrent: 3
      });
    }

    document.addEventListener("pointerdown", handlePointerDown, { capture: true });
    document.addEventListener("pointerover", handlePointerOver, { capture: true });

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, { capture: true });
      document.removeEventListener("pointerover", handlePointerOver, { capture: true });
    };
  }, []);

  useEffect(() => {
    const shouldPlayAmbient =
      settings.soundEnabled && settings.ambientEnabled && introState === "ready" && lifeViewMode === "map";

    if (!shouldPlayAmbient) {
      stopAudioElement(ambientAudioRef.current);
      ambientAudioRef.current = null;
      return;
    }

    if (!ambientAudioRef.current) {
      ambientAudioRef.current = new Audio(SOUND_PATHS.ambientSpace);
      ambientAudioRef.current.loop = true;
      ambientAudioRef.current.preload = "auto";
    }

    ambientAudioRef.current.volume = clampVolume(settings.ambientVolume * 0.22);
    ambientAudioRef.current.play().catch(() => {
      // User-gesture audio policies may block ambience until the first interaction.
    });
  }, [introState, lifeViewMode, settings.ambientEnabled, settings.ambientVolume, settings.soundEnabled]);

  useEffect(() => {
    saveRecordTags(recordTags);
  }, [recordTags]);

  useEffect(() => {
    saveRemovedRecords(removedRecords);
  }, [removedRecords]);

  useEffect(() => {
    saveDirectImports(directImports);
  }, [directImports]);

  useEffect(() => {
    saveLifeMapMilestones(lifeMilestones);
  }, [lifeMilestones]);

  useEffect(() => {
    if (!status || isScanning) return;

    const timer = window.setTimeout(() => {
      setStatus((currentStatus) => (currentStatus === status ? "" : currentStatus));
    }, 3600);

    return () => window.clearTimeout(timer);
  }, [status, isScanning]);

  useEffect(() => {
    if (!isPathPanelOpen) return;

    function closePathPanelFromOutside(event: PointerEvent) {
      const target = event.target as Node | null;

      if (target && pathControlRef.current?.contains(target)) {
        return;
      }

      setIsPathPanelOpen(false);
    }

    window.addEventListener("pointerdown", closePathPanelFromOutside);

    return () => {
      window.removeEventListener("pointerdown", closePathPanelFromOutside);
    };
  }, [isPathPanelOpen]);

  useEffect(() => {
    if (!isPathPanelOpen) {
      setIsPathDropActive(false);
      return;
    }

    let isDisposed = false;
    let disposeDragDrop: (() => void) | null = null;

    getCurrentWebview()
      .onDragDropEvent(async (event) => {
        if (isDisposed) return;

        if (event.payload.type === "enter" || event.payload.type === "over") {
          setIsPathDropActive(true);
          return;
        }

        if (event.payload.type === "leave") {
          setIsPathDropActive(false);
          return;
        }

        if (event.payload.type === "drop") {
          setIsPathDropActive(false);
          stageDroppedRecordPaths(event.payload.paths);
        }
      })
      .then((unlisten) => {
        if (isDisposed) {
          unlisten();
          return;
        }

        disposeDragDrop = unlisten;
      })
      .catch(() => {
        // Tauri drag/drop events are unavailable in browser preview; HTML drop remains as fallback.
      });

    return () => {
      isDisposed = true;
      disposeDragDrop?.();
      setIsPathDropActive(false);
    };
  }, [isPathPanelOpen, items, scannedFolders, settings.diaryPatterns]);

  const displayItems = useMemo(() => items.filter((item) => isArchiveItemVisibleToday(item, todayDate)), [items, todayDate]);
  const displayLifeEvents = useMemo(() => lifeEvents.filter((event) => isDateVisibleToday(event.date, todayDate)), [lifeEvents, todayDate]);
  const shouldPrepareFilterTargets = isFilterOpen || filter.detailTarget.length > 0 || filter.detailTargets.length > 0;
  const filterDetailTargets = useMemo(
    () => (shouldPrepareFilterTargets ? buildFilterDetailTargetOptions(displayItems) : []),
    [displayItems, shouldPrepareFilterTargets]
  );
  const visibleItems = useMemo(() => applyArchiveFilter(displayItems, filter), [displayItems, filter]);

  useEffect(() => {
    if (!isFilterOpen) return;

    const trimmedQuery = searchQuery.trim();
    if (trimmedQuery.length < 2) {
      setSearchHits([]);
      setSearchError(null);
      setIsSearchLoading(false);
      return;
    }

    setIsSearchLoading(true);
    setSearchError(null);

    const timer = window.setTimeout(() => {
      try {
        setSearchHits(searchIndexedArchiveItems(trimmedQuery, visibleItems));
        setSearchError(null);
      } catch (error) {
        setSearchError(error instanceof Error ? error.message : String(error));
        setSearchHits([]);
      } finally {
        setIsSearchLoading(false);
      }
    }, 520);

    return () => {
      window.clearTimeout(timer);
    };
  }, [isFilterOpen, searchQuery, visibleItems]);

  useEffect(() => {
    const trimmedQuery = quickSearchQuery.trim();
    if (trimmedQuery.length < 2) {
      setQuickSearchHits([]);
      setQuickSearchEventHits([]);
      setIsQuickSearchLoading(false);
      return;
    }

    setIsQuickSearchLoading(true);
    const timer = window.setTimeout(() => {
      setQuickSearchHits(searchIndexedArchiveItems(trimmedQuery, displayItems));
      setQuickSearchEventHits(searchLifeEvents(trimmedQuery, displayLifeEvents, eventCategories));
      setIsQuickSearchLoading(false);
    }, 360);

    return () => window.clearTimeout(timer);
  }, [displayItems, displayLifeEvents, eventCategories, quickSearchQuery]);

  const datedItems = useMemo(
    () => visibleItems.filter((item) => item.date !== "unknown"),
    [visibleItems]
  );

  const unknownItems = useMemo(
    () => visibleItems.filter((item) => item.date === "unknown"),
    [visibleItems]
  );

  const yearEventDates = useMemo(
    () => displayLifeEvents.filter((event) => event.scope !== "minor").map((event) => event.date),
    [displayLifeEvents]
  );

  const yearPoints = useMemo(
    () => buildPoints(datedItems, "year", profile?.birthDate, yearEventDates),
    [datedItems, profile?.birthDate, yearEventDates]
  );

  const points = useMemo(() => {
    const eventDates = displayLifeEvents
      .filter((event) => mode !== "year" || event.scope !== "minor")
      .map((event) => event.date);

    if (mode === "year") {
      return yearPoints;
    }

    if (mode === "month" && selectedYear) {
      return buildPoints(
        datedItems.filter((item) => item.date.startsWith(selectedYear)),
        "month",
        profile?.birthDate.startsWith(selectedYear) ? profile.birthDate : undefined,
        eventDates.filter((date) => date.startsWith(selectedYear))
      );
    }

    if (mode === "day" && selectedYear && selectedMonth) {
      const selectedMonthId = `${selectedYear}-${selectedMonth}`;

      return buildPoints(
        datedItems.filter((item) => item.date.startsWith(selectedMonthId)),
        "day",
        profile?.birthDate.startsWith(selectedMonthId) ? profile.birthDate : undefined,
        eventDates.filter((date) => date.startsWith(selectedMonthId))
      );
    }

    return [];
  }, [datedItems, displayLifeEvents, mode, profile?.birthDate, selectedMonth, selectedYear, yearPoints]);

  const duplicateGroups = useMemo(() => (isSettingsOpen ? getDuplicateGroups(displayItems) : []), [displayItems, isSettingsOpen]);
  const todayMemories = useMemo(() => getTodayMemories(displayItems), [displayItems]);
  const lifeStats = useMemo(
    () => (isStatsOpen ? buildLifeStats(displayItems, displayLifeEvents, profile) : []),
    [displayItems, displayLifeEvents, isStatsOpen, profile]
  );
  const quickSearchGroups = useMemo(
    () => groupQuickSearchResultsByDate(quickSearchHits, quickSearchEventHits, new Map(displayItems.map((item) => [item.path, item]))),
    [displayItems, quickSearchEventHits, quickSearchHits]
  );
  const quickSearchDateSet = useMemo(() => new Set(quickSearchGroups.map((group) => group.date)), [quickSearchGroups]);
  const isQuickSearchActive = quickSearchQuery.trim().length >= 2;
  const shouldShowQuickSearch = mode === "year" && timelineView === "line";
  const activeFilterCount = getActiveFilterCount(filter);
  const activeConditionChips = useMemo(
    () => buildActiveConditionChips(filter, filterDetailTargets, quickSearchQuery),
    [filter, filterDetailTargets, quickSearchQuery]
  );
  const isExpandedYearTimeline = mode === "year" && timelineView === "line" && points.length > 14;
  const timelineTravelPageCount = isExpandedYearTimeline ? Math.max(2, Math.ceil(points.length / TIMELINE_TRAVEL_POINTS_PER_PAGE)) : 1;
  const maxTimelineTravelPage = timelineTravelPageCount - 1;
  const yearTimelineTravelPageCount = yearPoints.length > 14 ? Math.max(2, Math.ceil(yearPoints.length / TIMELINE_TRAVEL_POINTS_PER_PAGE)) : 1;
  const maxYearTimelineTravelPage = yearTimelineTravelPageCount - 1;
  const isLifeMapMode = lifeViewMode === "map" && mode === "year" && timelineView === "line";
  const shouldShowPresentLabel = mode === "year" && (!isExpandedYearTimeline || timelineTravelPage >= maxTimelineTravelPage);
  const timelineEraNote = useMemo(() => getTimelineEraNote(timelineTravelPage), [timelineTravelPage]);
  const shouldShowTimelineEraNote =
    isExpandedYearTimeline &&
    introState === "ready" &&
    lifeViewMode === "travel" &&
    !isFilterOpen &&
    !isEventPanelOpen &&
    !isSettingsOpen &&
    !isSupportedFormatsOpen &&
    !isHelpOpen &&
    !isTodayMemoriesOpen &&
    !isStatsOpen &&
    !isUnknownFilesOpen;

  function restoreTimelineTravelPage() {
    setTimelineTravelPage(Math.min(timelineReturnPageRef.current, maxYearTimelineTravelPage));
  }

  useEffect(() => {
    setTimelineTravelPage((currentPage) => Math.min(currentPage, maxTimelineTravelPage));
  }, [maxTimelineTravelPage]);

  useEffect(() => {
    function handleTimelineKeyDown(event: globalThis.KeyboardEvent) {
      if (introState !== "ready") return;

      const shortcuts = settings.keyboardShortcuts;
      const isTyping = isShortcutInputTarget(event.target);

      if (isShortcutMatch(event, shortcuts.closeModal)) {
        if (closeTopOverlay()) {
          event.preventDefault();
        }
        return;
      }

      if (isTyping) return;

      if (isShortcutMatch(event, shortcuts.goBack) || (event.altKey && event.key === "ArrowLeft")) {
        event.preventDefault();
        if (!closeTopOverlay()) {
          goBack();
        }
        return;
      }

      if (hasOpenOverlay()) return;

      if (isShortcutMatch(event, shortcuts.switchLifeMap)) {
        event.preventDefault();
        if (!isLifeMapMode) switchLifeViewMode("map");
        return;
      }

      if (isShortcutMatch(event, shortcuts.switchTimeTravel)) {
        event.preventDefault();
        if (lifeViewMode !== "travel") switchLifeViewMode("travel");
        return;
      }

      if (isShortcutMatch(event, shortcuts.timelinePrev) && canMoveCurrentTimelineUnit(-1)) {
        event.preventDefault();
        moveCurrentTimelineUnit(-1);
      }

      if (isShortcutMatch(event, shortcuts.timelineNext) && canMoveCurrentTimelineUnit(1)) {
        event.preventDefault();
        moveCurrentTimelineUnit(1);
      }
    }

    function handleMouseBack(event: globalThis.MouseEvent) {
      if (event.button !== 3 || introState !== "ready") return;
      event.preventDefault();
      if (!closeTopOverlay()) {
        goBack();
      }
    }

    window.addEventListener("keydown", handleTimelineKeyDown);
    window.addEventListener("auxclick", handleMouseBack);
    window.addEventListener("mousedown", handleMouseBack);
    return () => {
      window.removeEventListener("keydown", handleTimelineKeyDown);
      window.removeEventListener("auxclick", handleMouseBack);
      window.removeEventListener("mousedown", handleMouseBack);
    };
  }, [
    deleteRequest,
    displayItems,
    introState,
    isEventPanelOpen,
    isFilterOpen,
    isHelpOpen,
    isLifeMapMode,
    isPathPanelOpen,
    isSettingsOpen,
    isSupportedFormatsOpen,
    isStatsOpen,
    isTodayMemoriesOpen,
    isUnknownFilesOpen,
    lifeViewMode,
    maxTimelineTravelPage,
    mode,
    selectedMonth,
    selectedPoint,
    selectedYear,
    settings.keyboardShortcuts,
    todayDate,
    timelineTravelPage,
    timelineView
  ]);

  function hasOpenOverlay() {
    return Boolean(
      isPathPanelOpen ||
      isFilterOpen ||
      isEventPanelOpen ||
      isSettingsOpen ||
      isHelpOpen ||
      isTodayMemoriesOpen ||
      isStatsOpen ||
      isUnknownFilesOpen ||
      deleteRequest
    );
  }

  function closeTopOverlay() {
    if (deleteRequest) {
      setDeleteRequest(null);
      return true;
    }
    if (isSettingsOpen) {
      setIsSettingsOpen(false);
      return true;
    }
    if (isSupportedFormatsOpen) {
      setIsSupportedFormatsOpen(false);
      return true;
    }
    if (isHelpOpen) {
      setIsHelpOpen(false);
      return true;
    }
    if (isEventPanelOpen) {
      setIsEventPanelOpen(false);
      return true;
    }
    if (isFilterOpen) {
      setIsFilterOpen(false);
      return true;
    }
    if (isStatsOpen) {
      setIsStatsOpen(false);
      return true;
    }
    if (isTodayMemoriesOpen) {
      setIsTodayMemoriesOpen(false);
      return true;
    }
    if (isUnknownFilesOpen) {
      setIsUnknownFilesOpen(false);
      return true;
    }
    if (isPathPanelOpen) {
      setIsPathPanelOpen(false);
      return true;
    }

    return false;
  }

  function playAppSound(path: string, volume = 1) {
    playConfiguredSound(settings, path, volume);
  }

  function finishIntro() {
    if (introTimer.current) {
      window.clearTimeout(introTimer.current);
      introTimer.current = null;
    }
    setIntroState("ready");
  }

  function skipIntro() {
    if (introTimer.current) {
      window.clearTimeout(introTimer.current);
      introTimer.current = null;
    }
    fadeOutAudioElement(introBirthAudioRef.current, 1100);
    introBirthAudioRef.current = null;
    setIntroState("ready");
  }

  function showTemporaryStatus(message: string, duration = 3600) {
    setStatus(message);
    window.setTimeout(() => {
      setStatus((currentStatus) => (currentStatus === message ? "" : currentStatus));
    }, duration);
  }

  function replayIntroFromStart() {
    if (drillTimer.current) {
      window.clearTimeout(drillTimer.current);
      drillTimer.current = null;
    }

    setIsSettingsOpen(false);
    setIsFilterOpen(false);
    setIsEventPanelOpen(false);
    setIsStatsOpen(false);
    setIsTodayMemoriesOpen(false);
    setIsUnknownFilesOpen(false);
    setTransitionDirection("forward");
    setDrillTransition(null);
    setMode("year");
    setTimelineView("line");
    setLifeViewMode("travel");
    setSelectedYear(null);
    setSelectedMonth(null);
    setSelectedPoint(null);
    setBackDestination(null);
    setSearchQuery("");
    setSearchHits([]);
    setSearchError(null);
    setIsSearchLoading(false);
    setIntroState("intro");
  }

  async function resetLifeLineToFirstRun() {
    const shouldReset = window.confirm(
      "LifeLine을 완전히 초기화할까요?\n\n스캔 기록, 적용 폴더, 설정, 태그, 중요 날짜, 프로필이 모두 초기 상태로 돌아갑니다.\n원본 사진/영상/일기 파일은 삭제하지 않습니다."
    );

    if (!shouldReset) return;

    const finalConfirmation = window.confirm(
      "마지막 확인입니다.\n\n초기화하면 앱 안의 기록 목록과 모든 세팅이 비워지고 처음 시작 화면으로 돌아갑니다.\n계속 진행할까요?"
    );

    if (!finalConfirmation) return;

    if (drillTimer.current) {
      window.clearTimeout(drillTimer.current);
      drillTimer.current = null;
    }

    if (introTimer.current) {
      window.clearTimeout(introTimer.current);
      introTimer.current = null;
    }

    analysisRunRef.current += 1;
    scannedFoldersRef.current = [];
    stopAudioElement(introBirthAudioRef.current);
    stopAudioElement(ambientAudioRef.current);
    introBirthAudioRef.current = null;
    ambientAudioRef.current = null;
    previewUrlCache.clear();
    clearLocalLifeData();

    try {
      await invoke("save_archive_state", {
        state: {
          folders: [],
          items: []
        } satisfies ArchiveState
      });
    } catch (error) {
      window.alert(error instanceof Error ? error.message : String(error));
      return;
    }

    setProfile(null);
    setIntroState("setup");
    setScanPath("");
    setItems([]);
    setScannedFolders([]);
    setMode("year");
    setTimelineView("line");
    setLifeViewMode("travel");
    setSelectedYear(null);
    setSelectedMonth(null);
    setSelectedPoint(null);
    setBackDestination(null);
    setStatus("");
    setStartupNotice("");
    setIsScanning(false);
    setIsPathPanelOpen(false);
    setScanProgress(null);
    setAnalysisProgress(null);
    setTransitionDirection("forward");
    setDrillTransition(null);
    setFilter(EMPTY_FILTER);
    setFilterPresets([]);
    setIsFilterOpen(false);
    setIsEventPanelOpen(false);
    setIsStatsOpen(false);
    setIsSettingsOpen(false);
    setIsTodayMemoriesOpen(false);
    setIsUnknownFilesOpen(false);
    setDeleteRequest(null);
    setLifeEvents([]);
    setEventCategories(DEFAULT_BOOKMARK_CATEGORIES);
    setSettings(DEFAULT_SETTINGS);
    setScanLog([]);
    setRecordTags({});
    setRemovedRecords([]);
    setDirectImports([]);
    setLifeMilestones(DEFAULT_LIFE_MAP_MILESTONES);
    setDirectImportProgress(null);
    setSearchQuery("");
    setSearchHits([]);
    setQuickSearchQuery("");
    setQuickSearchHits([]);
    setQuickSearchEventHits([]);
    setIsQuickSearchFocused(false);
    setIsQuickSearchLoading(false);
    setIsSearchLoading(false);
    setSearchError(null);
    window.alert("LifeLine을 처음 상태로 초기화했습니다. 원본 파일은 그대로 남아 있습니다.");
  }

  function applySearchAsFilter() {
    const trimmedQuery = searchQuery.trim();

    if (trimmedQuery.length < 2) {
      updateArchiveFilter({
        ...filter,
        searchQuery: "",
        searchItemPaths: []
      });
      setIsFilterOpen(false);
      return;
    }

    updateArchiveFilter({
      ...filter,
      searchQuery: trimmedQuery,
      searchItemPaths: searchHits.map((hit) => hit.item_path)
    });
    setIsFilterOpen(false);
  }

  function clearArchiveFilter() {
    updateArchiveFilter(EMPTY_FILTER);
    setSearchQuery("");
    setSearchHits([]);
    setSearchError(null);
    setIsSearchLoading(false);
  }

  function saveCurrentFilterPreset(name: string) {
    const trimmedName = name.trim();
    if (!trimmedName) return;

    const presetSearchQuery = searchQuery.trim() || filter.searchQuery.trim();
    const presetFilter = normalizeArchiveFilter({
      ...filter,
      searchQuery: presetSearchQuery,
      searchItemPaths: presetSearchQuery ? searchHits.map((hit) => hit.item_path) : []
    });
    const now = new Date().toISOString();

    setFilterPresets((currentPresets) => {
      const existingPreset = currentPresets.find((preset) => preset.name.trim().toLowerCase() === trimmedName.toLowerCase());
      const nextPreset: FilterPreset = {
        id: existingPreset?.id ?? createFilterPresetId(),
        name: trimmedName,
        filter: presetFilter,
        searchQuery: presetSearchQuery,
        createdAt: existingPreset?.createdAt ?? now,
        updatedAt: now
      };

      return [nextPreset, ...currentPresets.filter((preset) => preset.id !== nextPreset.id)].slice(0, 30);
    });
    showTemporaryStatus(`필터 프리셋 "${trimmedName}"을 저장했습니다.`);
  }

  function loadFilterPreset(presetId: string) {
    const preset = filterPresets.find((item) => item.id === presetId);
    if (!preset) return;

    const presetFilter = normalizeArchiveFilter(preset.filter);
    const presetSearchQuery = preset.searchQuery || presetFilter.searchQuery;

    updateArchiveFilter({
      ...presetFilter,
      searchQuery: presetSearchQuery,
      searchItemPaths: presetSearchQuery ? presetFilter.searchItemPaths : []
    });
    setSearchQuery(presetSearchQuery);
    setSearchHits([]);
    setSearchError(null);
    setIsSearchLoading(false);
    showTemporaryStatus(`필터 프리셋 "${preset.name}"을 불러왔습니다.`);
  }

  function removeFilterPreset(presetId: string) {
    setFilterPresets((currentPresets) => currentPresets.filter((preset) => preset.id !== presetId));
  }

  function requestDeleteItems(itemsToDelete: ArchiveItem[]) {
    const uniqueItems = getUniqueSourceItems(itemsToDelete);
    if (uniqueItems.length === 0) return;
    setDeleteRequest({ items: uniqueItems });
  }

  async function confirmDeleteItems() {
    if (!deleteRequest) return;

    const sourcePaths = getUniqueSourcePaths(deleteRequest.items);
    if (sourcePaths.length === 0) {
      setDeleteRequest(null);
      return;
    }

    const nextItems = items.filter((item) => !sourcePaths.includes(item.source_path));
    const removedRecords = items.length - nextItems.length;
    const removedSourceSet = new Set(sourcePaths);
    const removedItems = items.filter((item) => removedSourceSet.has(item.source_path));

    setItems(nextItems);
    setRemovedRecords((currentBatches) => [
      {
        id: `removed-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        removedAt: new Date().toISOString(),
        items: removedItems
      },
      ...currentBatches
    ].slice(0, 60));
    setRecordTags((currentTags) => {
      const nextTags = { ...currentTags };
      items.forEach((item) => {
        if (removedSourceSet.has(item.source_path)) {
          delete nextTags[getRecordKey(item)];
        }
      });
      return nextTags;
    });
    setSelectedPoint((currentPoint) => {
      if (!currentPoint) return currentPoint;
      const remainingItems = currentPoint.items.filter((item) => !removedSourceSet.has(item.source_path));
      if (remainingItems.length === 0) return null;
      if (currentPoint.isUnknown) return buildUnknownPoint(remainingItems);
      return buildDatePoint(currentPoint.id, remainingItems, profile?.birthDate);
    });
    setDeleteRequest(null);
    persistArchiveState(scannedFoldersRef.current, nextItems);
    showTemporaryStatus(
      `앱 목록에서 파일 ${sourcePaths.length.toLocaleString()}개, 기록 ${removedRecords.toLocaleString()}개를 제거했습니다. 원본 파일은 삭제하지 않았습니다.`
    );
  }

  function restoreRemovedBatch(batchId: string) {
    const batch = removedRecords.find((candidate) => candidate.id === batchId);
    if (!batch) return;

    const nextItems = mergeArchiveItems(items, batch.items);
    setItems(nextItems);
    setRemovedRecords((currentBatches) => currentBatches.filter((candidate) => candidate.id !== batchId));
    persistArchiveState(scannedFoldersRef.current, nextItems);
    showTemporaryStatus(`최근 제거한 기록 ${batch.items.length.toLocaleString()}개를 LifeLine에 다시 표시했습니다.`);
  }

  function restoreAllRemovedRecords() {
    const restoreItems = removedRecords.flatMap((batch) => batch.items);
    if (restoreItems.length === 0) return;

    const nextItems = mergeArchiveItems(items, restoreItems);
    setItems(nextItems);
    setRemovedRecords([]);
    persistArchiveState(scannedFoldersRef.current, nextItems);
    showTemporaryStatus(`최근 제거한 기록 ${restoreItems.length.toLocaleString()}개를 모두 복구했습니다.`);
  }

  function removeDirectImportRecord(importId: string) {
    const importRecord = directImports.find((record) => record.id === importId);
    if (!importRecord) return;

    const sourceSet = new Set(importRecord.sourcePaths);
    const pathSet = new Set(importRecord.itemPaths);
    const removedItems = items.filter((item) => sourceSet.has(item.source_path) || pathSet.has(item.path));

    if (removedItems.length === 0) {
      setDirectImports((currentImports) => currentImports.filter((record) => record.id !== importId));
      setDirectImportProgress((currentProgress) =>
        currentProgress?.importRecordId === importId
          ? {
              ...currentProgress,
              importRecordId: undefined,
              removedCount: 0,
              autoDismissAt: Date.now() + 8000,
              isComplete: true
            }
          : currentProgress
      );
      showTemporaryStatus("이미 LifeLine에서 제거된 직접 추가 기록입니다.");
      return;
    }

    if (
      !window.confirm(
        `직접 추가한 기록 ${removedItems.length.toLocaleString()}개를 LifeLine에서만 제거할까요?\n원본 파일은 삭제되지 않습니다.`
      )
    ) {
      return;
    }

    const nextItems = items.filter((item) => !removedItems.some((removedItem) => removedItem.path === item.path));
    const removedSourcePaths = new Set(removedItems.map((item) => item.source_path));

    setItems(nextItems);
    setRemovedRecords((currentBatches) => [
      {
        id: `removed-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        removedAt: new Date().toISOString(),
        items: removedItems
      },
      ...currentBatches
    ].slice(0, 60));
    setRecordTags((currentTags) => {
      const nextTags = { ...currentTags };
      removedItems.forEach((item) => delete nextTags[getRecordKey(item)]);
      return nextTags;
    });
    setDirectImports((currentImports) => currentImports.filter((record) => record.id !== importId));
    setDirectImportProgress((currentProgress) =>
      currentProgress?.importRecordId === importId
        ? {
            ...currentProgress,
            importRecordId: undefined,
            removedCount: removedItems.length,
            autoDismissAt: Date.now() + 8000,
            isComplete: true
          }
        : currentProgress
    );
    setSelectedPoint((currentPoint) => {
      if (!currentPoint) return currentPoint;
      const remainingItems = currentPoint.items.filter((item) => !removedSourcePaths.has(item.source_path));
      if (remainingItems.length === 0) return null;
      if (currentPoint.isUnknown) return buildUnknownPoint(remainingItems);
      return buildDatePoint(currentPoint.id, remainingItems, profile?.birthDate);
    });
    persistArchiveState(scannedFoldersRef.current, nextItems);
    showTemporaryStatus(`직접 추가한 기록 ${removedItems.length.toLocaleString()}개를 LifeLine에서만 제거했습니다.`);
  }

  function classifyUnknownItem(item: ArchiveItem, nextKind: ArchiveKind, nextDate: string) {
    if (!isFullDate(nextDate)) {
      setStatus("날짜를 YYYY-MM-DD 형식으로 먼저 지정해 주세요.");
      return;
    }

    const nextItems = items.map((currentItem) =>
      currentItem.path === item.path
        ? {
            ...currentItem,
            kind: nextKind,
            date: nextDate
          }
        : currentItem
    );

    setItems(nextItems);
    persistArchiveState(scannedFoldersRef.current, nextItems);
    setStatus(`${item.name} 파일을 ${KIND_LABEL[nextKind]} 기록으로 분류했습니다.`);
  }

  async function chooseFolder() {
    const selected = await open({
      directory: true,
      multiple: false,
      title: "LifeLine 기록 폴더 선택"
    });

    if (typeof selected === "string") {
      setScanPath(selected);
      stageDroppedRecordPaths([selected]);
      return;
      setStatus("폴더를 선택했습니다. 적용을 누르면 시간선에 기록이 올라갑니다.");
    }
  }

  async function chooseRecordFiles() {
    const selected = await open({
      directory: false,
      multiple: true,
      title: "LifeLine 기록 파일 선택"
    });

    if (Array.isArray(selected)) {
      stageDroppedRecordPaths(selected);
    } else if (typeof selected === "string") {
      stageDroppedRecordPaths([selected]);
    }
  }

  function togglePathPanel() {
    setIsPathPanelOpen((isOpen) => {
      if (!isOpen) {
        setScanPath("");
        setDroppedRecordPaths([]);
      }

      return !isOpen;
    });
  }

  function openSupportedFormatsFromPathPanel() {
    setIsPathPanelOpen(false);
    setIsSupportedFormatsOpen(true);
  }

  function getDroppedRecordPaths(dataTransfer: DataTransfer) {
    const paths = Array.from(dataTransfer.files)
      .map((file) => {
        const droppedFile = file as DroppedFileWithPath;
        return droppedFile.path || droppedFile.webkitRelativePath || "";
      })
      .filter(Boolean);

    return [...new Set(paths)];
  }

  function looksLikeDirectoryPath(path: string) {
    const lastSegment = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
    return !/\.[^\\/.\s]{1,12}$/.test(lastSegment);
  }

  function getPathExtension(path: string) {
    const fileName = getPathFileName(path);
    const match = fileName.match(/\.([^.\s\\/]+)$/);
    return match?.[1]?.toLowerCase() ?? "";
  }

  function getFastImportKind(path: string): ArchiveKind | undefined {
    if (looksLikeDirectoryPath(path)) return undefined;

    const extension = getPathExtension(path);
    const normalizedPath = path.toLowerCase();

    if (["jpg", "jpeg", "png", "webp", "gif", "heic"].includes(extension)) return "photo";
    if (["mp4", "mov", "avi", "mkv", "webm"].includes(extension)) return "video";
    if (["mp3", "wav", "flac", "m4a", "aac", "ogg"].includes(extension)) return "music";
    if (extension === "pdf") return "diary";
    if (extension === "ics") return "calendar";
    if (extension === "json" && (normalizedPath.includes("timeline") || normalizedPath.includes("location") || normalizedPath.includes("takeout"))) return "location";
    if ((extension === "html" || extension === "htm" || extension === "csv") && normalizedPath.includes("discord")) return "chat";
    if (extension === "txt" && (normalizedPath.includes("kakaotalk") || normalizedPath.includes("kakao") || normalizedPath.includes("talk_") || normalizedPath.includes("discord"))) return "chat";

    return undefined;
  }

  function getFastImportLabel(kind?: ArchiveKind) {
    if (!kind) return "자동 판별";
    return KIND_LABEL[kind] ?? "자동 판별";
  }

  function buildFastImportBatches(paths: string[]) {
    const batchMap = new Map<string, FastImportBatch>();

    for (const path of paths) {
      const forcedKind = getFastImportKind(path);
      const key = forcedKind ?? "auto";
      const currentBatch = batchMap.get(key);

      if (currentBatch) {
        currentBatch.paths.push(path);
      } else {
        batchMap.set(key, {
          paths: [path],
          forcedKind,
          label: getFastImportLabel(forcedKind)
        });
      }
    }

    return [...batchMap.values()];
  }

  function stageDroppedRecordPaths(paths: string[]) {
    const uniquePaths = [...new Set(paths.filter(Boolean))];

    if (uniquePaths.length === 0) {
      setStatus("드롭한 항목의 실제 경로를 읽지 못했습니다. 특정 파일만 추가하기 또는 폴더 선택을 사용해주세요.");
      return;
    }

    setDroppedRecordPaths((currentPaths) => {
      const currentSet = new Set(currentPaths);
      const nextPaths = [...currentPaths, ...uniquePaths.filter((path) => !currentSet.has(path))];
      const addedCount = nextPaths.length - currentPaths.length;
      const duplicateCount = uniquePaths.length - addedCount;
      const duplicateText = duplicateCount > 0 ? ` 중복 ${duplicateCount.toLocaleString()}개는 제외했습니다.` : "";
      setStatus(`${addedCount.toLocaleString()}개 항목을 대기 목록에 추가했습니다.${duplicateText} 확인 후 추가 버튼을 눌러주세요.`);
      return nextPaths;
    });
    return;
    setStatus(`${uniquePaths.length.toLocaleString()}개 항목을 드롭했습니다. 확인 후 추가 버튼을 눌러주세요.`);
  }

  function removeDroppedRecordPath(path: string) {
    setDroppedRecordPaths((currentPaths) => currentPaths.filter((currentPath) => currentPath !== path));
  }

  async function importDroppedFilePaths(paths: string[]) {
    if (paths.length === 0) return;
    const directoryCount = paths.filter(looksLikeDirectoryPath).length;
    const fileCount = paths.length - directoryCount;
    const importTitle = directoryCount > 0 && fileCount > 0
      ? "선택한 항목"
      : directoryCount > 0
        ? "선택한 폴더"
        : "선택한 파일";

    setStatus("");
    setDirectImportProgress({
      title: importTitle,
      total: paths.length,
      processed: 0,
      currentPath: paths[0] ?? "",
      addedCount: 0,
      skippedCount: 0,
      errorCount: 0,
      isComplete: false,
      fileReports: createPendingImportFileReports(paths)
    });

    try {
      const previousItems = items;
      const importBatches = buildFastImportBatches(paths);
      let processedPathCount = 0;
      let batchItems: ArchiveItem[] = [];
      let batchLog: ScanLogEntry[] = [];

      for (const batch of importBatches) {
        setDirectImportProgress((currentProgress) => currentProgress ? {
          ...currentProgress,
          title: `${importTitle} · ${batch.label}`,
          processed: processedPathCount,
          currentPath: batch.paths[0] ?? currentProgress.currentPath
        } : currentProgress);

        const batchResult = await invoke<ScanResult>("scan_files", {
          paths: batch.paths,
          diaryPatterns: settings.diaryPatterns,
          forcedKind: batch.forcedKind
        });

        batchItems = [...batchItems, ...batchResult.items];
        batchLog = [...batchLog, ...batchResult.log];
        processedPathCount += batch.paths.length;

        setDirectImportProgress((currentProgress) => currentProgress ? {
          ...currentProgress,
          processed: processedPathCount,
          currentPath: batch.paths[batch.paths.length - 1] ?? currentProgress.currentPath
        } : currentProgress);
      }

      const result: ScanResult = {
        items: batchItems,
        log: batchLog
      };
      const importedFolderPaths = paths.filter(looksLikeDirectoryPath).map(normalizeFolderPath);
      const rescannedFolderPaths = importedFolderPaths.filter((path) => scannedFoldersRef.current.some((folder) => isSameFolder(folder, path)));
      const scannedItems = result.items;
      const pendingDiaryCount = getPendingDiarySources(scannedItems).length;
      const baseItems = rescannedFolderPaths.length > 0
        ? items.filter((item) => !rescannedFolderPaths.some((folder) => isPathInsideFolder(item.source_path || item.path, folder)))
        : items;
      const nextItems = mergeArchiveItems(baseItems, scannedItems);
      const errorCount = result.log.filter((entry) => entry.status === "failed").length;
      const unknownCount = result.log.filter((entry) => entry.status === "unknown").length;
      const previousRecordKeys = new Set(previousItems.map(getRecordKey));
      const scannedRecordKeys = new Set(scannedItems.map(getRecordKey));
      const importedItems = nextItems.filter((item) => scannedRecordKeys.has(getRecordKey(item)) && !previousRecordKeys.has(getRecordKey(item)));
      const addedCount = importedItems.length;
      const skippedCount = Math.max(0, scannedItems.length - addedCount);
      const fileReports = buildDirectImportFileReports(paths, previousItems, scannedItems, result.log, "file", importedItems);
      const importRecordId = importedItems.length > 0 ? createDirectImportId() : undefined;

      setItems(nextItems);
      setScanLog((currentLog) => [...result.log, ...currentLog].slice(0, 500));
      const nextFolders = importedFolderPaths.length > 0
        ? [...scannedFoldersRef.current, ...importedFolderPaths.filter((path) => !scannedFoldersRef.current.some((folder) => isSameFolder(folder, path)))]
        : scannedFoldersRef.current;
      if (nextFolders.length !== scannedFoldersRef.current.length) {
        setScannedFolders(nextFolders);
      }
      if (importedItems.length > 0) {
        setDirectImports((currentImports) => [
          createDirectImportRecord({
            id: importRecordId,
            title: importTitle,
            formatId: "dropped-files",
            sourceType: "direct_add",
            mode: "file",
            sourcePaths: paths,
            items: importedItems,
            addedCount,
            skippedCount,
            errorCount
          }),
          ...currentImports
        ].slice(0, 80));
      }
      setFilter(EMPTY_FILTER);
      setSearchQuery("");
      setSearchHits([]);
      setSearchError(null);
      setIsSearchLoading(false);
      setTransitionDirection("forward");
      setDrillTransition(null);
      setMode("year");
      setTimelineView("line");
      setSelectedYear(null);
      setSelectedMonth(null);
      setSelectedPoint(null);
      setBackDestination(null);
      await persistArchiveState(nextFolders, nextItems);
      startDiaryAnalysis(scannedItems);
      setDirectImportProgress({
        title: importTitle,
        total: paths.length,
        processed: paths.length,
        currentPath: paths[paths.length - 1] ?? "",
        addedCount,
        skippedCount,
        errorCount,
        unknownCount,
        recordRange: getRecordDateRange(importedItems.length > 0 ? importedItems : scannedItems),
        importRecordId,
        autoDismissAt: Date.now() + 12000,
        isComplete: true,
        fileReports
      });

      if (pendingDiaryCount > 0) {
        showTemporaryStatus(`PDF 일기 ${pendingDiaryCount.toLocaleString()}개는 이어서 분석합니다.`);
      } else {
        setStatus("");
      }
      window.setTimeout(() => setDirectImportProgress(null), 12000);
    } catch (error) {
      setDirectImportProgress({
        title: importTitle,
        total: paths.length,
        processed: paths.length,
        currentPath: paths[paths.length - 1] ?? "",
        addedCount: 0,
        skippedCount: 0,
        errorCount: 1,
        autoDismissAt: Date.now() + 8000,
        isComplete: true,
        fileReports: paths.map((path) => ({
          path,
          status: "failed",
          addedCount: 0,
          skippedCount: 0,
          errorCount: 1,
          message: error instanceof Error ? error.message : String(error)
        }))
      });
      setStatus("");
      window.setTimeout(() => setDirectImportProgress(null), 8000);
    }
  }

  async function handlePathPanelDrop(event: ReactDragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    setIsPathDropActive(false);

    const droppedPaths = getDroppedRecordPaths(event.dataTransfer);
    stageDroppedRecordPaths(droppedPaths);
  }

  async function handleDroppedRecordPaths(droppedPaths: string[]) {
    if (droppedPaths.length === 0) {
      setStatus("드롭한 항목의 실제 경로를 읽지 못했습니다. 폴더 선택 또는 특정 파일만 추가하기를 사용해주세요.");
      return;
    }

    const directoryPaths = droppedPaths.filter(looksLikeDirectoryPath);
    const filePaths = droppedPaths.filter((path) => !looksLikeDirectoryPath(path));

    setIsPathPanelOpen(false);
    setIsPathDropActive(false);

    if (directoryPaths.length > 0) {
      await importDroppedFilePaths(directoryPaths);
    }

    if (filePaths.length > 0) {
      await importDroppedFilePaths(filePaths);
    }

    setDroppedRecordPaths([]);
  }

  async function applyScanPath(pathOverride?: string) {
    const trimmedPath = (pathOverride ?? scanPath).trim();
    const normalizedPath = normalizeFolderPath(trimmedPath);

    if (!trimmedPath) {
      setStatus("먼저 적용할 폴더를 선택해 주세요.");
      return;
    }

    const isRescan = scannedFolders.some((folder) => isSameFolder(folder, normalizedPath));

    setIsScanning(true);
    analysisRunRef.current += 1;
    setAnalysisProgress(null);
    setScanProgress({ processed: 0, total: 0, current_path: "" });
    setStatus("폴더를 적용하는 중입니다. PDF 일기도 읽기 때문에 큰 폴더는 조금 걸릴 수 있어요.");

    try {
      const result = await invoke<ScanResult>("scan_directory", {
        path: trimmedPath,
        diaryPatterns: settings.diaryPatterns
      });
      const scannedItems = result.items;

      const pendingDiaryCount = getPendingDiarySources(scannedItems).length;
      const previousPaths = new Set(items.map((item) => item.path));
      const baseItems = isRescan
        ? items.filter((item) => !isPathInsideFolder(item.source_path || item.path, normalizedPath))
        : items;
      const nextItems = mergeArchiveItems(baseItems, scannedItems);
      const addedCount = Math.max(0, nextItems.length - baseItems.length);
      const importedItems = nextItems.filter(
        (item) =>
          !previousPaths.has(item.path) &&
          scannedItems.some((scannedItem) => scannedItem.path === item.path)
      );
      const nextFolders = isRescan ? scannedFolders : [...scannedFolders, normalizedPath];
      const totalDatedCount = nextItems.filter((item) => item.date !== "unknown").length;

      setItems(nextItems);
      setScanLog((currentLog) => [...result.log, ...currentLog].slice(0, 500));
      if (importedItems.length > 0) {
        setDirectImports((currentImports) => [
          createDirectImportRecord({
            title: "경로 스캔",
            formatId: "folder-scan",
            sourceType: "folder_scan",
            mode: "directory",
            sourcePaths: [normalizedPath],
            items: importedItems,
            addedCount: importedItems.length,
            skippedCount: Math.max(0, scannedItems.length - importedItems.length),
            errorCount: result.log.filter((entry) => entry.status === "failed").length
          }),
          ...currentImports
        ].slice(0, 80));
      }
      setScannedFolders(nextFolders);
      setTransitionDirection("forward");
      setDrillTransition(null);
      setMode("year");
      setTimelineView("line");
      setSelectedYear(null);
      setSelectedMonth(null);
      setSelectedPoint(null);
      setBackDestination(null);
      setScanProgress(null);
      setScanPath("");
      setIsPathPanelOpen(false);
      showTemporaryStatus(
        addedCount === 0
          ? `변경사항 없음. 현재 시간선에는 ${totalDatedCount.toLocaleString()}개의 날짜 기록이 있습니다.`
          : `${isRescan ? "기존 폴더에서 " : ""}${addedCount.toLocaleString()}개의 새 기록을 추가했고, 현재 시간선에는 ${totalDatedCount.toLocaleString()}개의 날짜 기록이 있습니다.${scannedItems.length > addedCount ? ` 중복 의심 기록 ${scannedItems.length - addedCount}개는 건너뛰었습니다.` : ""}${pendingDiaryCount > 0 ? ` 일기 PDF ${pendingDiaryCount.toLocaleString()}개는 뒤에서 분석합니다.` : ""}`
      );
      persistArchiveState(nextFolders, nextItems);
      startDiaryAnalysis(scannedItems);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setIsScanning(false);
    }
  }

  async function startDiaryAnalysis(scanItems: ArchiveItem[]) {
    const diarySources = getPendingDiarySources(scanItems);
    const runId = analysisRunRef.current + 1;
    analysisRunRef.current = runId;

    if (diarySources.length === 0) {
      setAnalysisProgress(null);
      return;
    }

    for (const [index, sourcePath] of diarySources.entries()) {
      if (analysisRunRef.current !== runId) return;

      setAnalysisProgress({
        processed: index,
        total: diarySources.length,
        current_path: sourcePath
      });

      try {
        const analyzedItems = await invoke<ArchiveItem[]>("analyze_diary_file", {
          path: sourcePath
        });

        if (analysisRunRef.current !== runId) return;

        setItems((currentItems) => {
          const nextItems = replaceDiarySourceItems(currentItems, sourcePath, analyzedItems);
          persistArchiveState(scannedFoldersRef.current, nextItems);
          return nextItems;
        });
      } catch {
        // A broken PDF should not stop the rest of the archive from becoming usable.
      }
    }

    if (analysisRunRef.current === runId) {
      setAnalysisProgress({
        processed: diarySources.length,
        total: diarySources.length,
        current_path: "done"
      });
      window.setTimeout(() => {
        if (analysisRunRef.current === runId) setAnalysisProgress(null);
      }, 900);
      setStatus(`일기 PDF ${diarySources.length.toLocaleString()}개 분석을 마쳤습니다. 다음 스캔부터는 캐시를 사용합니다.`);
    }
  }

  function removeAppliedFolder(folder: string) {
    const nextFolders = scannedFolders.filter((currentFolder) => !isSameFolder(currentFolder, folder));
    const nextItems = items.filter((item) => !isPathInsideFolder(item.source_path, folder));

    analysisRunRef.current += 1;
    setAnalysisProgress(null);
    setItems(nextItems);
    setScannedFolders(nextFolders);
    setTransitionDirection("backward");
    setDrillTransition(null);
    setMode("year");
    setTimelineView("line");
    setSelectedYear(null);
    setSelectedMonth(null);
    setSelectedPoint(null);
    setBackDestination(null);
    persistArchiveState(nextFolders, nextItems);
    setStatus(`폴더를 목록에서 뺐습니다. 현재 ${nextItems.length.toLocaleString()}개의 기록이 남아 있습니다.`);
  }

  function selectPoint(point: TimelinePoint) {
    playAppSound(SOUND_PATHS.timelineSelect, 0.42);
    setBackDestination(null);
    timelineReturnPageRef.current = timelineTravelPage;

    if (point.isUnknown) {
      setSelectedPoint(point);
      return;
    }

    if (mode === "year") {
      drillInto(point, () => {
        setSelectedYear(point.id);
        setSelectedMonth(null);
        setSelectedPoint(null);
        setTimelineView("line");
        setMode("month");
      });
      return;
    }

    if (mode === "month") {
      drillInto(point, () => {
        setSelectedMonth(point.id.slice(5, 7));
        setSelectedPoint(null);
        setTimelineView("line");
        setMode("day");
      });
      return;
    }

    drillInto(point, () => {
      setSelectedPoint(point);
    });
  }

  function openEventDate(event: LifeEvent) {
    if (!isFullDate(event.date)) return;
    playAppSound(SOUND_PATHS.timelineSelect, 0.38);
    setIsStatsOpen(false);
    setBackDestination(isStatsOpen ? "stats" : "home");

    if (drillTimer.current) {
      window.clearTimeout(drillTimer.current);
      drillTimer.current = null;
    }

    const [year, month] = event.date.split("-");
    const dayItems = items.filter((item) => item.date === event.date);

    setTransitionDirection("forward");
    setDrillTransition(null);
    setTimelineView("line");
    setSelectedYear(year);
    setSelectedMonth(month);
    setMode("day");
    setSelectedPoint(buildDatePoint(event.date, dayItems, profile?.birthDate));
  }

  function drillInto(point: TimelinePoint, next: () => void) {
    if (drillTimer.current) window.clearTimeout(drillTimer.current);

    setTransitionDirection("forward");
    setDrillTransition({ id: point.id, position: point.position });

    drillTimer.current = window.setTimeout(() => {
      next();
      setDrillTransition(null);
      drillTimer.current = null;
    }, DRILL_DURATION_MS);
  }

  function goBack() {
    setTransitionDirection("backward");
    setDrillTransition(null);

    if (selectedPoint) {
      setSelectedPoint(null);
      if (backDestination) {
        if (backDestination === "today") {
          setIsTodayMemoriesOpen(true);
        } else if (backDestination === "stats") {
          setIsStatsOpen(true);
        } else if (backDestination === "search" && quickSearchQuery.trim().length >= 2) {
          setIsQuickSearchFocused(true);
        }
        setBackDestination(null);
        setMode("year");
        setTimelineView("line");
        setSelectedYear(null);
        setSelectedMonth(null);
        restoreTimelineTravelPage();
      }
      return;
    }

    if (backDestination === "stats" && (mode === "day" || mode === "month")) {
      setBackDestination(null);
      setIsStatsOpen(true);
      setMode("year");
      setTimelineView("line");
      setSelectedYear(null);
      setSelectedMonth(null);
      restoreTimelineTravelPage();
      return;
    }

    if (mode === "day") {
      setMode("month");
      setTimelineView("line");
      setSelectedMonth(null);
      return;
    }

    if (mode === "month") {
      setMode("year");
      setTimelineView("line");
      setSelectedYear(null);
      restoreTimelineTravelPage();
    }
  }

  function updateArchiveFilter(nextFilter: ArchiveFilter) {
    setFilter(nextFilter);
    setTransitionDirection("backward");
    setDrillTransition(null);
    setMode("year");
    setTimelineView("line");
    setSelectedYear(null);
    setSelectedMonth(null);
    setSelectedPoint(null);
    setBackDestination(null);
    setIsStatsOpen(false);
  }

  function removeActiveConditionChip(chip: ActiveConditionChip) {
    if (chip.type === "quick-search") {
      setQuickSearchQuery("");
      setQuickSearchHits([]);
      setQuickSearchEventHits([]);
      setIsQuickSearchLoading(false);
      return;
    }

    if (chip.type === "kind") {
      updateArchiveFilter({ ...filter, kind: "all", detailTarget: "", detailTargets: [] });
      return;
    }

    if (chip.type === "target") {
      updateArchiveFilter({
        ...filter,
        detailTarget: filter.detailTarget === chip.targetKey ? "" : filter.detailTarget,
        detailTargets: filter.detailTargets.filter((target) => target !== chip.targetKey)
      });
      return;
    }

    if (chip.type === "date") {
      updateArchiveFilter({
        ...filter,
        dateMode: "all",
        year: "",
        month: "",
        startDate: "",
        endDate: ""
      });
      return;
    }

    if (chip.type === "filter-search") {
      updateArchiveFilter({ ...filter, searchQuery: "", searchItemPaths: [] });
      setSearchQuery("");
      setSearchHits([]);
      setSearchError(null);
      setIsSearchLoading(false);
    }
  }

  function switchLifeViewMode(nextMode: LifeViewMode) {
    setLifeViewMode(nextMode);
    setTransitionDirection(nextMode === "map" ? "backward" : "forward");
    setDrillTransition(null);
    setSelectedPoint(null);
    setBackDestination(null);

    if (nextMode === "map") {
      setMode("year");
      setTimelineView("line");
      setSelectedYear(null);
      setSelectedMonth(null);
    }
  }

  function moveCalendarMonth(offset: number) {
    if (!selectedYear || !selectedMonth) return;

    playAppSound(SOUND_PATHS.timelineMove, 0.38);
    const nextDate = new Date(Number(selectedYear), Number(selectedMonth) - 1 + offset, 1);
    if (toMonthInputValue(nextDate) > todayDate.slice(0, 7)) return;
    setSelectedYear(String(nextDate.getFullYear()));
    setSelectedMonth(String(nextDate.getMonth() + 1).padStart(2, "0"));
    setSelectedPoint(null);
  }

  function moveCalendarYear(offset: number) {
    if (!selectedYear) return;

    const nextYear = Number(selectedYear) + offset;
    const birthYear = profile?.birthDate ? new Date(profile.birthDate).getFullYear() : null;
    const currentYear = new Date(todayDate).getFullYear();
    if ((birthYear && nextYear < birthYear) || nextYear > currentYear) return;

    playAppSound(SOUND_PATHS.timelineMove, 0.38);
    setSelectedYear(String(nextYear));
    setSelectedMonth(null);
    setSelectedPoint(null);
  }

  function moveSelectedDay(offset: number) {
    if (!selectedPoint || !isFullDate(selectedPoint.id)) return;

    playAppSound(SOUND_PATHS.timelineMove, 0.38);
    const [year, month, day] = selectedPoint.id.split("-").map(Number);
    const nextDate = new Date(year, month - 1, day + offset);
    const nextDateId = toDateInputValue(nextDate);
    if (nextDateId > todayDate) return;
    const nextItems = displayItems.filter((item) => item.date === nextDateId);

    setSelectedYear(String(nextDate.getFullYear()));
    setSelectedMonth(String(nextDate.getMonth() + 1).padStart(2, "0"));
    setSelectedPoint(buildDatePoint(nextDateId, nextItems, profile?.birthDate));
  }

  function canMoveCurrentTimelineUnit(offset: number) {
    if (selectedPoint && isFullDate(selectedPoint.id)) return offset < 0 || selectedPoint.id < todayDate;
    if (mode === "month" && selectedYear) {
      const nextYear = Number(selectedYear) + offset;
      const birthYear = profile?.birthDate ? new Date(profile.birthDate).getFullYear() : null;
      const currentYear = new Date(todayDate).getFullYear();
      return (!birthYear || nextYear >= birthYear) && nextYear <= currentYear;
    }
    if (mode === "day" && selectedYear && selectedMonth) {
      const nextDate = new Date(Number(selectedYear), Number(selectedMonth) - 1 + offset, 1);
      return toMonthInputValue(nextDate) <= todayDate.slice(0, 7);
    }
    if (lifeViewMode !== "travel" || mode !== "year" || timelineView !== "line") return false;
    const nextPage = timelineTravelPage + offset;
    return nextPage >= 0 && nextPage <= maxTimelineTravelPage;
  }

  function moveCurrentTimelineUnit(offset: number) {
    if (selectedPoint && isFullDate(selectedPoint.id)) {
      moveSelectedDay(offset);
      return;
    }

    if (mode === "month" && selectedYear) {
      moveCalendarYear(offset);
      return;
    }

    if (mode === "day" && selectedYear && selectedMonth) {
      moveCalendarMonth(offset);
      return;
    }

    if (canMoveCurrentTimelineUnit(offset)) {
      moveTimelineTravelPage(offset);
    }
  }

  function canDragTimelineBackground() {
    if (timelineView !== "line") return false;
    if (drillTransition || isHelpOpen || isFilterOpen || isEventPanelOpen || isStatsOpen || isSettingsOpen || isSupportedFormatsOpen || isPathPanelOpen) {
      return false;
    }
    if (isTodayMemoriesOpen || isUnknownFilesOpen || isDayDetailCardOpen || deleteRequest) return false;
    return canMoveCurrentTimelineUnit(-1) || canMoveCurrentTimelineUnit(1);
  }

  function isTimelineDragStartBlocked(target: EventTarget | null) {
    if (!(target instanceof Element)) return true;
    return Boolean(
      target.closest(
        "button, a, input, textarea, select, [contenteditable='true'], .time-signal, .event-branch, .event-branch-text, .timeline-travel-controls, .timeline-unit-controls"
      )
    );
  }

  function resetTimelineDrag(event?: ReactPointerEvent<HTMLDivElement>) {
    const dragState = timelineDragRef.current;
    if (event && dragState) {
      try {
        event.currentTarget.releasePointerCapture(dragState.pointerId);
      } catch {
        // Pointer capture may already be released by the browser.
      }
    }
    timelineDragRef.current = null;
    setIsTimelineDragging(false);
    setTimelineDragOffset(0);
  }

  function handleTimelinePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!canDragTimelineBackground() || isTimelineDragStartBlocked(event.target)) return;

    timelineDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY
    };
    setIsTimelineDragging(true);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Some embedded/webview environments can refuse capture; the drag still works without it.
    }
    event.preventDefault();
  }

  function handleTimelinePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const dragState = timelineDragRef.current;
    if (!dragState || event.pointerId !== dragState.pointerId) return;

    const deltaX = event.clientX - dragState.startX;
    const dragDirection = deltaX < 0 ? 1 : -1;
    const canMoveTowardDrag = canMoveCurrentTimelineUnit(dragDirection);
    const dragSign = deltaX < 0 ? -1 : 1;
    const dragDistance = Math.abs(deltaX);
    const resistedDistance = canMoveTowardDrag
      ? Math.min(
          TIMELINE_DRAG_VISUAL_LIMIT_PX,
          dragDistance <= TIMELINE_DRAG_THRESHOLD_PX
            ? dragDistance
            : TIMELINE_DRAG_THRESHOLD_PX + (dragDistance - TIMELINE_DRAG_THRESHOLD_PX) * TIMELINE_DRAG_OVER_THRESHOLD_RESISTANCE
        )
      : Math.min(TIMELINE_DRAG_EDGE_LIMIT_PX, dragDistance * TIMELINE_DRAG_EDGE_RESISTANCE);
    const visualOffset = dragSign * resistedDistance;
    setTimelineDragOffset(visualOffset);
  }

  function handleTimelinePointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const dragState = timelineDragRef.current;
    if (!dragState) return;

    const deltaX = event.clientX - dragState.startX;
    const deltaY = event.clientY - dragState.startY;
    const absX = Math.abs(deltaX);
    const absY = Math.abs(deltaY);

    resetTimelineDrag(event);

    if (absX < TIMELINE_DRAG_THRESHOLD_PX || absX <= absY * 1.15) return;

    const offset = deltaX < 0 ? 1 : -1;
    if (canMoveCurrentTimelineUnit(offset)) {
      moveCurrentTimelineUnit(offset);
    }
  }

  function moveTimelineTravelPage(offset: number) {
    playAppSound(SOUND_PATHS.timelineMove, 0.46);
    setTimelineTravelPage((currentPage) => Math.max(0, Math.min(maxTimelineTravelPage, currentPage + offset)));
  }

  function changeCalendarMonth(year: number, month: number) {
    setSelectedYear(String(year));
    setSelectedMonth(String(month).padStart(2, "0"));
    setSelectedPoint(null);
    setBackDestination(null);
  }

  function addLifeEvent(event: Omit<LifeEvent, "id" | "createdAt">) {
    setLifeEvents((currentEvents) =>
      [
        ...currentEvents,
        {
          ...event,
          scope: event.scope ?? "major",
          categoryId: normalizeBookmarkCategoryId(event.categoryId, eventCategories),
          id: createLifeEventId(),
          createdAt: new Date().toISOString()
        }
      ].sort((left, right) => left.date.localeCompare(right.date))
    );
    setStatus(`${event.date}을 중요한 날로 표시했습니다.`);
  }

  function removeLifeEvent(id: string) {
    setLifeEvents((currentEvents) => currentEvents.filter((event) => event.id !== id));
  }

  function updateLifeEvent(id: string, updates: Pick<LifeEvent, "title" | "description"> & { categoryId?: string }) {
    const title = updates.title.trim();
    if (!title) {
      setStatus("중요한 날 이름은 비워둘 수 없습니다.");
      return;
    }

    setLifeEvents((currentEvents) =>
      currentEvents.map((event) =>
        event.id === id
          ? {
              ...event,
              title,
              description: updates.description.trim(),
              categoryId: normalizeBookmarkCategoryId(updates.categoryId ?? event.categoryId, eventCategories)
            }
          : event
      )
    );
    setStatus("중요한 날 이름을 수정했습니다.");
  }

  function addBookmarkCategory(name: string, color: string) {
    const trimmedName = name.trim();
    if (!trimmedName) return;

    setEventCategories((currentCategories) => {
      if (currentCategories.some((category) => category.name.toLocaleLowerCase() === trimmedName.toLocaleLowerCase())) {
        setStatus("이미 있는 북마크 유형입니다.");
        return currentCategories;
      }

      const now = new Date().toISOString();
      return [
        ...currentCategories,
        {
          id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          name: trimmedName,
          color: normalizeEventColor(color),
          isDefault: false,
          createdAt: now,
          updatedAt: now
        }
      ];
    });
  }

  function updateBookmarkCategory(id: string, updates: Pick<BookmarkCategory, "name" | "color">) {
    const trimmedName = updates.name.trim();
    if (!trimmedName) return;

    setEventCategories((currentCategories) =>
      currentCategories.map((category) =>
        category.id === id
          ? {
              ...category,
              name: trimmedName,
              color: normalizeEventColor(updates.color),
              updatedAt: new Date().toISOString()
            }
          : category
      )
    );
  }

  function removeBookmarkCategory(id: string) {
    const category = eventCategories.find((candidate) => candidate.id === id);
    if (!category || category.isDefault) {
      setStatus("기본 북마크 유형은 삭제할 수 없습니다.");
      return;
    }

    const usedCount = lifeEvents.filter((event) => event.categoryId === id).length;
    if (
      usedCount > 0 &&
      !window.confirm(`${category.name} 유형을 사용 중인 중요한 날 ${usedCount}개를 기타로 옮길까요?`)
    ) {
      return;
    }

    setLifeEvents((currentEvents) =>
      currentEvents.map((event) =>
        event.categoryId === id ? { ...event, categoryId: DEFAULT_BOOKMARK_CATEGORY_ID } : event
      )
    );
    setEventCategories((currentCategories) => currentCategories.filter((candidate) => candidate.id !== id));
  }

  function openStatsTarget(target: LifeStatsTarget) {
    playAppSound(SOUND_PATHS.timelineSelect, 0.38);
    setIsStatsOpen(false);
    setBackDestination("stats");
    setTransitionDirection("forward");
    setDrillTransition(null);
    setTimelineView("line");
    setLifeViewMode("travel");

    if (target.type === "date") {
      const [year, month] = target.value.split("-");
      const dayItems = items.filter((item) => item.date === target.value);
      setSelectedYear(year);
      setSelectedMonth(month);
      setMode("day");
      setSelectedPoint(buildDatePoint(target.value, dayItems, profile?.birthDate));
      return;
    }

    if (target.type === "month") {
      const [year, month] = target.value.split("-");
      setSelectedYear(year);
      setSelectedMonth(month);
      setMode("day");
      setSelectedPoint(null);
      return;
    }

    setSelectedYear(target.value);
    setSelectedMonth(null);
    setMode("month");
    setSelectedPoint(null);
  }

  function openArchiveItemDate(item: ArchiveItem, options?: { backDestination?: BackDestination }) {
    setIsSettingsOpen(false);
    setIsTodayMemoriesOpen(false);
    setIsStatsOpen(false);
    setBackDestination(options?.backDestination ?? null);

    if (item.date === "unknown") {
      setSelectedPoint(buildUnknownPoint([item]));
      return;
    }

    const [year, month] = item.date.split("-");
    const dayItems = items.filter((currentItem) => currentItem.date === item.date);

    setTransitionDirection("forward");
    setDrillTransition(null);
    setTimelineView("line");
    setSelectedYear(year);
    setSelectedMonth(month);
    setMode("day");
    setSelectedPoint(buildDatePoint(item.date, dayItems, profile?.birthDate));
  }

  function addRecordTag(item: ArchiveItem, tag: string) {
    const normalizedTag = tag.trim();
    if (!normalizedTag) return;

    setRecordTags((currentTags) => {
      const key = getRecordKey(item);
      const existing = currentTags[key] ?? [];
      if (existing.some((value) => value.toLowerCase() === normalizedTag.toLowerCase())) return currentTags;

      return {
        ...currentTags,
        [key]: [...existing, normalizedTag]
      };
    });
  }

  function removeRecordTag(item: ArchiveItem, tag: string) {
    setRecordTags((currentTags) => {
      const key = getRecordKey(item);
      const nextTags = (currentTags[key] ?? []).filter((value) => value !== tag);
      const nextMap = { ...currentTags };

      if (nextTags.length === 0) {
        delete nextMap[key];
      } else {
        nextMap[key] = nextTags;
      }

      return nextMap;
    });
  }

  async function exportBackup() {
    const target = await save({
      title: "LifeLine 백업 저장",
      defaultPath: `lifeline-backup-${toDateInputValue(new Date())}.json`,
      filters: [{ name: "LifeLine Backup", extensions: ["json"] }]
    });

    if (!target) return;

    const payload: BackupPayload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      archive: { folders: scannedFolders, items },
      profile,
      events: lifeEvents,
      eventCategories,
      settings: sanitizeSettingsForBackup(settings),
      scanLog,
      recordTags,
      removedRecords,
      directImports,
      lifeMilestones
    };

    await invoke("write_text_file", {
      path: target,
      content: JSON.stringify(payload, null, 2)
    });
    setStatus("백업 파일을 저장했습니다.");
  }

  async function importBackup() {
    const selected = await open({
      multiple: false,
      title: "LifeLine 백업 불러오기",
      filters: [{ name: "LifeLine Backup", extensions: ["json"] }]
    });

    if (typeof selected !== "string") return;

    const rawBackup = await invoke<string>("read_text_file", { path: selected });
    const backup = JSON.parse(rawBackup) as Partial<BackupPayload>;

    if (!backup.archive?.items || !backup.archive.folders) {
      setStatus("올바른 LifeLine 백업 파일이 아닙니다.");
      return;
    }

    const restoredItems = dedupeArchiveItems(backup.archive.items);

    setItems(restoredItems);
    setScannedFolders(backup.archive.folders);
    const restoredCategories = normalizeBookmarkCategories(backup.eventCategories);
    setEventCategories(restoredCategories);
    setLifeEvents(normalizeLifeEvents(backup.events ?? [], restoredCategories));
    setSettings(normalizeAppSettings(backup.settings));
    setScanLog(backup.scanLog ?? []);
    setRecordTags(backup.recordTags ?? {});
    setRemovedRecords(normalizeRemovedRecords(backup.removedRecords ?? []));
    setDirectImports(normalizeDirectImports(backup.directImports ?? []));
    setLifeMilestones(normalizeLifeMapMilestones(backup.lifeMilestones));

    if (backup.profile) {
      setProfile(backup.profile);
      saveLifeProfile(backup.profile);
    }

    await persistArchiveState(backup.archive.folders, restoredItems);
    setSelectedPoint(null);
    setBackDestination(null);
    setMode("year");
    setTimelineView("line");
    setSelectedYear(null);
    setSelectedMonth(null);
    setStatus("백업을 복원했습니다.");
  }

  async function importCalendarIcs() {
    const selected = await open({
      multiple: false,
      title: "네이버 캘린더 .ics 가져오기",
      filters: [{ name: "Calendar", extensions: ["ics"] }]
    });

    if (typeof selected !== "string") return;

    const previousPaths = new Set(items.map((item) => item.path));
    setDirectImportProgress({
      title: "네이버 캘린더",
      total: 1,
      processed: 0,
      currentPath: selected,
      addedCount: 0,
      skippedCount: 0,
      errorCount: 0,
      isComplete: false,
      fileReports: createPendingImportFileReports([selected])
    });

    try {
      const calendarText = await invoke<string>("read_text_file", { path: selected });
      const calendarItems = parseIcsCalendarItems(calendarText, selected);

      if (calendarItems.length === 0) {
        setDirectImportProgress({
          title: "네이버 캘린더",
          total: 1,
          processed: 1,
          currentPath: selected,
          addedCount: 0,
          skippedCount: 0,
          errorCount: 0,
          autoDismissAt: Date.now() + 12000,
          isComplete: true,
          fileReports: [{
            path: selected,
            status: "skipped",
            addedCount: 0,
            skippedCount: 0,
            errorCount: 0,
            message: "가져올 수 있는 일정이 없습니다."
          }]
        });
        setStatus("가져올 수 있는 일정이 없습니다.");
        window.setTimeout(() => setDirectImportProgress(null), 12000);
        return;
      }

      const nextItems = mergeArchiveItems(items, calendarItems);
      const importedItems = nextItems.filter((item) => !previousPaths.has(item.path) && item.source_path === selected);
      const addedCount = Math.max(0, nextItems.length - items.length);
      setItems(nextItems);
      await persistArchiveState(scannedFolders, nextItems);
      if (importedItems.length > 0) {
        setDirectImports((currentImports) => [
          createDirectImportRecord({
            title: "네이버 캘린더",
            formatId: "calendar",
            sourceType: "calendar_ics",
            mode: "calendar",
            sourcePaths: [selected],
            items: importedItems,
            addedCount,
            skippedCount: Math.max(0, calendarItems.length - addedCount),
            errorCount: 0
          }),
          ...currentImports
        ].slice(0, 80));
      }
      setDirectImportProgress({
        title: "네이버 캘린더",
        total: 1,
        processed: 1,
        currentPath: selected,
        addedCount,
        skippedCount: Math.max(0, calendarItems.length - addedCount),
        errorCount: 0,
        autoDismissAt: Date.now() + 12000,
        isComplete: true,
        fileReports: [{
          path: selected,
          status: addedCount > 0 ? "added" : "skipped",
          addedCount,
          skippedCount: Math.max(0, calendarItems.length - addedCount),
          errorCount: 0,
          message: addedCount > 0 ? "캘린더 일정이 추가되었습니다." : "이미 가져온 캘린더 일정입니다."
        }]
      });
      setStatus(
        addedCount === 0
          ? "이미 가져온 캘린더 일정입니다."
          : `캘린더 일정 ${addedCount.toLocaleString()}개를 LifeLine에 가져왔습니다.`
      );
      window.setTimeout(() => setDirectImportProgress(null), 12000);
    } catch (error) {
      setDirectImportProgress({
        title: "네이버 캘린더",
        total: 1,
        processed: 1,
        currentPath: selected,
        addedCount: 0,
        skippedCount: 0,
        errorCount: 1,
        autoDismissAt: Date.now() + 8000,
        isComplete: true,
        fileReports: [{
          path: selected,
          status: "failed",
          addedCount: 0,
          skippedCount: 0,
          errorCount: 1,
          message: error instanceof Error ? error.message : String(error)
        }]
      });
      setStatus(error instanceof Error ? error.message : String(error));
      window.setTimeout(() => setDirectImportProgress(null), 8000);
    }
  }

  async function importSupportedFiles(format: SupportedFileFormat, mode: "file" | "directory" = "file") {
    const selected = await open({
      directory: mode === "directory",
      multiple: true,
      title: mode === "directory" ? `${format.title} 폴더 추가` : `${format.title} 파일 추가`,
      filters: mode === "file" ? [{ name: format.title, extensions: format.extensions }] : undefined
    });

    const paths = Array.isArray(selected) ? selected : typeof selected === "string" ? [selected] : [];
    if (paths.length === 0) return;

    setStatus(`${format.title} ${mode === "directory" ? "폴더" : "파일"}을 추가하는 중입니다.`);
    setDirectImportProgress({
      title: format.title,
      total: paths.length,
      processed: 0,
      currentPath: paths[0] ?? "",
      addedCount: 0,
      skippedCount: 0,
      errorCount: 0,
      isComplete: false,
      fileReports: createPendingImportFileReports(paths)
    });

    try {
      const previousItems = items;
      const result = await invoke<ScanResult>("scan_files", {
        paths,
        diaryPatterns: settings.diaryPatterns,
        forcedKind: format.forcedKind
      });
      const scannedItems = result.items;
      const pendingDiaryCount = getPendingDiarySources(scannedItems).length;
      const nextItems = mergeArchiveItems(items, scannedItems);
      const errorCount = result.log.filter((entry) => entry.status === "failed").length;
      const unknownCount = result.log.filter((entry) => entry.status === "unknown").length;
      const previousRecordKeys = new Set(previousItems.map(getRecordKey));
      const scannedRecordKeys = new Set(scannedItems.map(getRecordKey));
      const importedItems = nextItems.filter((item) => !previousRecordKeys.has(getRecordKey(item)) && scannedRecordKeys.has(getRecordKey(item)));
      const addedCount = importedItems.length;
      const skippedCount = Math.max(0, scannedItems.length - addedCount);
      const fileReports = buildDirectImportFileReports(paths, previousItems, scannedItems, result.log, mode, importedItems);
      const importRecordId = importedItems.length > 0 ? createDirectImportId() : undefined;

      setItems(nextItems);
      setScanLog((currentLog) => [...result.log, ...currentLog].slice(0, 500));
      if (importedItems.length > 0) {
        setDirectImports((currentImports) => [
          createDirectImportRecord({
            id: importRecordId,
            title: format.title,
            formatId: format.id,
            sourceType: "direct_add",
            mode,
            sourcePaths: paths,
            items: importedItems,
            addedCount,
            skippedCount,
            errorCount
          }),
          ...currentImports
        ].slice(0, 80));
      }
      setFilter(EMPTY_FILTER);
      setSearchQuery("");
      setSearchHits([]);
      setSearchError(null);
      setIsSearchLoading(false);
      setTransitionDirection("forward");
      setDrillTransition(null);
      setMode("year");
      setTimelineView("line");
      setSelectedYear(null);
      setSelectedMonth(null);
      setSelectedPoint(null);
      setBackDestination(null);
      await persistArchiveState(scannedFoldersRef.current, nextItems);
      startDiaryAnalysis(scannedItems);
      setDirectImportProgress({
        title: format.title,
        total: paths.length,
        processed: paths.length,
        currentPath: paths[paths.length - 1] ?? "",
        addedCount,
        skippedCount,
        errorCount,
        unknownCount,
        recordRange: getRecordDateRange(importedItems.length > 0 ? importedItems : scannedItems),
        importRecordId,
        autoDismissAt: Date.now() + 12000,
        isComplete: true,
        fileReports
      });

      showTemporaryStatus(
        addedCount === 0
          ? `${format.title}에서 새로 추가된 기록이 없습니다.${skippedCount > 0 ? ` 중복으로 보이는 기록 ${skippedCount.toLocaleString()}개는 건너뛰었습니다.` : ""}`
          : `${format.title} 기록 ${addedCount.toLocaleString()}개를 추가했습니다.${pendingDiaryCount > 0 ? ` PDF 일기 ${pendingDiaryCount.toLocaleString()}개는 이어서 분석합니다.` : ""}`
      );
      window.setTimeout(() => setDirectImportProgress(null), 12000);
    } catch (error) {
      setDirectImportProgress({
        title: format.title,
        total: paths.length,
        processed: paths.length,
        currentPath: paths[paths.length - 1] ?? "",
        addedCount: 0,
        skippedCount: 0,
        errorCount: 1,
        autoDismissAt: Date.now() + 8000,
        isComplete: true,
        fileReports: paths.map((path) => ({
          path,
          status: "failed",
          addedCount: 0,
          skippedCount: 0,
          errorCount: 1,
          message: error instanceof Error ? error.message : String(error)
        }))
      });
      setStatus(error instanceof Error ? error.message : String(error));
      window.setTimeout(() => setDirectImportProgress(null), 8000);
    }
  }

  async function showDatabasePath() {
    try {
      const path = await invoke<string>("get_database_path");
      await invoke("reveal_path", { path });
      setStatus("DB 파일이 있는 폴더를 열었습니다.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  function startLifeWithProfile(nextProfile: LifeProfile) {
    saveLifeProfile(nextProfile);
    setProfile(nextProfile);
    setIntroState(settings.showIntroOnLaunch ? "intro" : "ready");
  }

  if (introState === "setup") {
    return <ProfileSetup onStart={startLifeWithProfile} />;
  }

  const shouldShowEdgeFlow = introState !== "intro" && !selectedPoint && !isDayDetailCardOpen;
  const canShowLeftFlow = shouldShowEdgeFlow && canMoveCurrentTimelineUnit(-1);
  const canShowRightFlow = shouldShowEdgeFlow && canMoveCurrentTimelineUnit(1);
  const canDragTimeline = canDragTimelineBackground();
  const directImportFlowState = getDirectImportFlowState(directImportProgress);

  return (
    <>
    <main
      className={`lifeline-stage app-main ${introState === "intro" ? "intro-playing" : "ready-main"} ${isHelpOpen ? "help-guide-active" : ""} motion-${settings.motionLevel}`}
      data-import-flow={directImportFlowState}
    >
      <EdgeFlowHints left={canShowLeftFlow} right={canShowRightFlow} />
      <header className="topbar">
        <div className="topbar-brand" data-tour-id="app-title">
          <p className="kicker">LifeLine</p>
          <h1>{profile?.name?.trim() ? `${profile.name.trim()}의 생애 아카이브` : "개인 생애 아카이브"}</h1>
          <p className="topbar-subtitle">사진, 일기, 채팅, 영상을 날짜별로 정리합니다.</p>
        </div>

        <div className="path-control" ref={pathControlRef} data-tour-id="path-settings">
          <button
            type="button"
            className="path-toggle path-toggle-labeled"
            onClick={togglePathPanel}
            aria-label="기록 추가"
            title="기록 추가"
          >
            <img src={BUTTON_ICON_PATHS.addRecord} alt="" aria-hidden="true" />
            <span>기록 추가</span>
          </button>

          {isPathPanelOpen ? (
            <div
              className="path-panel"
              data-drop-active={isPathDropActive ? "true" : "false"}
              onDragEnter={(event) => {
                event.preventDefault();
                setIsPathDropActive(true);
              }}
              onDragOver={(event) => {
                event.preventDefault();
                setIsPathDropActive(true);
              }}
              onDragLeave={(event) => {
                if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                setIsPathDropActive(false);
              }}
              onDrop={handlePathPanelDrop}
            >
              <div className="path-panel-head">
                <div>
                  <p className="kicker">IMPORT</p>
                  <strong>기록 폴더 추가</strong>
                  <span>기록 파일이 들어 있는 폴더를 선택하면 날짜별 시간선에 반영합니다.</span>
                </div>
                <button type="button" className="path-panel-close" onClick={() => setIsPathPanelOpen(false)} aria-label="닫기">
                  닫기
                </button>
              </div>
              <div className="path-panel-note">
                사진, 일기, 채팅 파일을 모아둔 폴더를 선택해주세요. 지원하지 않는 파일은 자동으로 제외되고, 이미 들어온 기록은 중복으로 추가되지 않습니다.
              </div>
              <div
                className="path-import-steps"
                data-has-items={droppedRecordPaths.length > 0 ? "true" : "false"}
                data-running={isScanning ? "true" : "false"}
                aria-label="기록 추가 단계"
              >
                <span data-step="select">
                  <b>1</b>
                  항목 선택
                </span>
                <span data-step="review">
                  <b>2</b>
                  대기 목록 확인
                </span>
                <span data-step="import">
                  <b>3</b>
                  추가 실행
                </span>
              </div>
              <div className="path-drop-zone" aria-label="기록 파일 또는 폴더 드롭 영역">
                <span>+</span>
                <strong>파일이나 폴더를 여기에 놓기</strong>
                <small>지원 형식만 가져오고, 이미 들어온 기록은 중복으로 제외합니다.</small>
              </div>
              <div className="path-pick-actions">
                <button type="button" onClick={chooseFolder}>
                  폴더 선택
                </button>
                <button type="button" className="ghost-button" onClick={chooseRecordFiles}>
                  파일 선택
                </button>
              </div>
              {droppedRecordPaths.length > 0 ? (
                <div className="path-drop-preview">
                  <div>
                    <strong>드롭한 항목</strong>
                    <span>{droppedRecordPaths.length.toLocaleString()}개 항목이 추가 대기 중입니다.</span>
                  </div>
                  <ul>
                    {droppedRecordPaths.map((path) => (
                      <li key={path}>
                        <span>{getPathFileName(path)}</span>
                        <button type="button" onClick={() => removeDroppedRecordPath(path)} disabled={isScanning} aria-label={`${getPathFileName(path)} 제거`}>
                          ×
                        </button>
                      </li>
                    ))}
                  </ul>
                  <div className="path-drop-preview-actions">
                    <button type="button" className="path-drop-add-button" onClick={() => handleDroppedRecordPaths(droppedRecordPaths)} disabled={isScanning}>
                      {isScanning ? "추가 중" : "드롭한 항목 추가"}
                    </button>
                    <button type="button" className="ghost-button" onClick={() => setDroppedRecordPaths([])} disabled={isScanning}>
                      비우기
                    </button>
                  </div>
                </div>
              ) : null}
              <details className="path-advanced-entry">
                <summary>직접 경로 입력</summary>
                <div className="path-picker-row">
                  <input
                    value={scanPath}
                    onChange={(event) => setScanPath(event.target.value)}
                    placeholder="기록 폴더 경로"
                  />
                  <button type="button" className="ghost-button" onClick={chooseFolder}>
                    폴더 찾기
                  </button>
                </div>
                <div className="path-actions">
                  <button type="button" onClick={() => applyScanPath()} disabled={isScanning}>
                    {isScanning ? "적용 중" : "경로 적용"}
                  </button>
                </div>
              </details>
              <button type="button" className="path-format-help-button" onClick={openSupportedFormatsFromPathPanel}>
                지원 형식과 가져오는 법 보기
              </button>
              <ScannedFolderList folders={scannedFolders} onRemove={removeAppliedFolder} />
            </div>
          ) : null}
        </div>

        <div className="topbar-search-row" data-tour-id="memory-search">
          {shouldShowQuickSearch ? (
            <QuickSearchBox
              query={quickSearchQuery}
              groups={quickSearchGroups}
              isFocused={isQuickSearchFocused}
              isLoading={isQuickSearchLoading}
              onChange={setQuickSearchQuery}
              onFocus={() => setIsQuickSearchFocused(true)}
              onClose={() => setIsQuickSearchFocused(false)}
              onClear={() => {
                setQuickSearchQuery("");
                setQuickSearchHits([]);
                setQuickSearchEventHits([]);
                setIsQuickSearchLoading(false);
              }}
              onOpenDate={(date) => {
                const dayItems = items.filter((item) => item.date === date);
                setIsQuickSearchFocused(false);
                setBackDestination("search");
                setTransitionDirection("forward");
                setDrillTransition(null);
                setTimelineView("line");
                setLifeViewMode("travel");
                if (isFullDate(date)) {
                  const [year, month] = date.split("-");
                  setSelectedYear(year);
                  setSelectedMonth(month);
                  setMode("day");
                  setSelectedPoint(buildDatePoint(date, dayItems, profile?.birthDate));
                }
                playAppSound(SOUND_PATHS.timelineSelect, 0.36);
              }}
            />
          ) : null}
        </div>

        <button type="button" className="help-toggle" onClick={() => setIsHelpOpen(true)} aria-label="도움말" title="도움말">
          ?
        </button>

        <button type="button" className="settings-toggle" data-tour-id="settings-button" onClick={() => setIsSettingsOpen(true)} aria-label="설정 열기">
          ⚙
        </button>

        {isScanning ? <ProgressMeter progress={scanProgress} /> : null}
        {!isScanning && analysisProgress ? <AnalysisMeter progress={analysisProgress} /> : null}
        {!isScanning && !analysisProgress && directImportProgress ? (
          <DirectImportMeter
            progress={directImportProgress}
            onRemoveImport={directImportProgress.importRecordId ? removeDirectImportRecord : undefined}
            onDismiss={() => setDirectImportProgress(null)}
          />
        ) : null}
      </header>

      {isFilterOpen ? (
        <FilterPanel
          filter={filter}
          presets={filterPresets}
          itemCount={visibleItems.length}
          detailTargetOptions={filterDetailTargets}
          searchQuery={searchQuery}
          searchHits={searchHits}
          searchItems={visibleItems}
          isSearchLoading={isSearchLoading}
          searchError={searchError}
          onChange={updateArchiveFilter}
          onSearchChange={setSearchQuery}
          onOpenItem={(item) => {
            setIsFilterOpen(false);
            openArchiveItemDate(item, { backDestination: "search" });
          }}
          onSavePreset={saveCurrentFilterPreset}
          onLoadPreset={loadFilterPreset}
          onRemovePreset={removeFilterPreset}
          onClose={() => setIsFilterOpen(false)}
          onApply={applySearchAsFilter}
          onReset={clearArchiveFilter}
        />
      ) : null}

      {isEventPanelOpen ? (
        <EventPanel
          scope={mode === "year" ? "major" : "minor"}
          categories={eventCategories}
          events={displayLifeEvents}
          onAdd={(event) => {
            addLifeEvent(event);
            setIsEventPanelOpen(false);
          }}
          onAddBookmarkCategory={addBookmarkCategory}
          onUpdateBookmarkCategory={updateBookmarkCategory}
          onRemoveBookmarkCategory={removeBookmarkCategory}
          onClose={() => setIsEventPanelOpen(false)}
        />
      ) : null}

      {isSettingsOpen ? (
        <SettingsPanel
          settings={settings}
          items={displayItems}
          scannedFolders={scannedFolders}
          scanLog={scanLog}
          duplicateGroups={duplicateGroups}
          recordTags={recordTags}
          removedRecords={removedRecords}
          directImports={directImports}
          onClose={() => setIsSettingsOpen(false)}
          onSettingsChange={(partialSettings) => setSettings((currentSettings) => ({ ...currentSettings, ...partialSettings }))}
          onExportBackup={exportBackup}
          onImportBackup={importBackup}
          onImportCalendarIcs={importCalendarIcs}
          onImportSupportedFiles={importSupportedFiles}
          onShowDatabasePath={showDatabasePath}
          onOpenItem={openArchiveItemDate}
          onClearScanLog={() => setScanLog([])}
          onRestoreRemovedBatch={restoreRemovedBatch}
          onRestoreAllRemovedRecords={restoreAllRemovedRecords}
          onRemoveDirectImport={removeDirectImportRecord}
          onReplayIntro={replayIntroFromStart}
          onResetApp={resetLifeLineToFirstRun}
          onTestSound={(path, volume) => playAppSound(path, volume)}
        />
      ) : null}

      {isSupportedFormatsOpen ? (
        <div
          className="filter-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setIsSupportedFormatsOpen(false);
            }
          }}
        >
          <section className="filter-panel settings-panel supported-formats-standalone-modal" role="dialog" aria-modal="true" aria-label="지원 형식과 가져오는 법">
            <button type="button" className="panel-close" onClick={() => setIsSupportedFormatsOpen(false)} aria-label="닫기">
              닫기
            </button>
            <SupportedFormatsPanel
              settings={settings}
              items={displayItems}
              directImports={directImports}
              selectedId={selectedSupportedFormatId}
              onSelect={setSelectedSupportedFormatId}
              onToggleHint={(id) => toggleFreshnessHint(settings, (partialSettings) => setSettings((currentSettings) => ({ ...currentSettings, ...partialSettings })), id)}
              onImportCalendarIcs={importCalendarIcs}
              onImportSupportedFiles={importSupportedFiles}
            />
          </section>
        </div>
      ) : null}

      {isHelpOpen ? <HelpTour steps={HELP_TOUR_STEPS} onClose={() => setIsHelpOpen(false)} /> : null}

      {isTodayMemoriesOpen ? (
        <TodayMemoriesPanel
          memories={todayMemories}
          onClose={() => setIsTodayMemoriesOpen(false)}
          onOpenItem={(item) => {
            playAppSound(SOUND_PATHS.timelineSelect, 0.38);
            openArchiveItemDate(item, { backDestination: "today" });
          }}
        />
      ) : null}

      {isStatsOpen ? (
        <LifeStatsPanel
          stats={lifeStats}
          events={displayLifeEvents}
          categories={eventCategories}
          onClose={() => setIsStatsOpen(false)}
          onOpenTarget={openStatsTarget}
          onOpenEvent={openEventDate}
        />
      ) : null}

      {isUnknownFilesOpen ? (
        <UnknownFilesPanel
          items={unknownItems}
          onClose={() => setIsUnknownFilesOpen(false)}
          onClassifyItem={classifyUnknownItem}
          onRequestDelete={requestDeleteItems}
        />
      ) : null}

      {deleteRequest ? (
        <DeleteConfirmModal
          items={deleteRequest.items}
          onCancel={() => setDeleteRequest(null)}
          onConfirm={confirmDeleteItems}
        />
      ) : null}

      <section className="void-space">
        {!selectedPoint && unknownItems.length > 0 ? (
          <UnknownDock items={unknownItems} onOpen={() => setIsUnknownFilesOpen(true)} />
        ) : null}
        {!selectedPoint ? (
          <TodayMemoryDock count={todayMemories.length} onOpen={() => setIsTodayMemoriesOpen(true)} />
        ) : null}
        {selectedPoint ? (
          <DayDetail
            point={selectedPoint}
            allItems={displayItems}
            events={getEventsForPoint(selectedPoint, displayLifeEvents)}
            eventCategories={eventCategories}
            recordTags={recordTags}
            onBack={goBack}
            onMoveDay={moveSelectedDay}
            onAddEvent={addLifeEvent}
            onUpdateEvent={updateLifeEvent}
            onRemoveEvent={removeLifeEvent}
            onAddTag={addRecordTag}
            onRemoveTag={removeRecordTag}
            onRequestDelete={requestDeleteItems}
            onDetailCardOpenChange={setIsDayDetailCardOpen}
            privacyModeEnabled={settings.privacyModeEnabled}
          />
        ) : (
          <>
            <div className="timeline-meta">
              {mode === "year" ? null : <strong className="timeline-context-title">{renderModeLabel(mode, selectedYear, selectedMonth)}</strong>}
              <div className="life-view-switch" data-active-mode={lifeViewMode} data-tour-id="life-view-switch" aria-label="생애 보기 모드">
                <button
                  type="button"
                  data-active={lifeViewMode === "travel" ? "true" : "false"}
                  onClick={() => switchLifeViewMode("travel")}
                >
                  시간 여행
                </button>
                <button
                  type="button"
                  data-active={lifeViewMode === "map" ? "true" : "false"}
                  onClick={() => switchLifeViewMode("map")}
                >
                  생애 지도
                </button>
              </div>
              <button
                type="button"
                className="view-toggle ui-icon-button"
                data-tour-id="filter-button"
                onClick={() => setIsFilterOpen(true)}
                aria-label="필터"
                title="필터"
              >
                <ButtonIcon src={BUTTON_ICON_PATHS.filter} label="필터" />
                {activeFilterCount > 0 ? <b className="ui-icon-button-badge">{activeFilterCount}</b> : null}
              </button>
              <button
                type="button"
                className="view-toggle ui-icon-button"
                data-tour-id="stats-button"
                onClick={() => setIsStatsOpen(true)}
                aria-label="흔적"
                title="흔적"
              >
                <ButtonIcon src={BUTTON_ICON_PATHS.stats} label="흔적" />
              </button>
              <button
                type="button"
                className="view-toggle event-add-toggle ui-icon-button"
                data-tour-id="event-add-button"
                onClick={() => setIsEventPanelOpen(true)}
                aria-label="중요한 날 추가"
                title="중요한 날 추가"
              >
                <ButtonIcon src={BUTTON_ICON_PATHS.importantDay} label="중요한 날 추가" />
              </button>
              {mode === "day" ? (
                <button
                  type="button"
                  className="view-toggle"
                  onClick={() => setTimelineView((view) => (view === "line" ? "calendar" : "line"))}
                >
                  {timelineView === "line" ? "달력형식으로 보기" : "시간선으로 보기"}
                </button>
              ) : null}
              {mode !== "year" || selectedPoint ? (
                <button type="button" className="view-toggle timeline-back-action ui-icon-button" onClick={goBack} aria-label="뒤로" title="뒤로">
                  <ButtonIcon src={BUTTON_ICON_PATHS.back} label="뒤로" />
                </button>
              ) : null}
            </div>

            {shouldShowTimelineEraNote ? (
              <div className="timeline-era-note" aria-live="polite">
                <strong>{timelineEraNote.title}</strong>
                <span>{timelineEraNote.body}</span>
              </div>
            ) : null}

            {activeConditionChips.length > 0 ? (
              <div className="active-condition-chips" aria-label="현재 적용 중인 필터와 검색">
                <span>적용 중</span>
                {activeConditionChips.map((chip) => (
                  <button type="button" key={chip.id} onClick={() => removeActiveConditionChip(chip)}>
                    {chip.label}
                    <b aria-hidden="true">×</b>
                  </button>
                ))}
              </div>
            ) : null}

            {isExpandedYearTimeline && lifeViewMode === "travel" ? (
              <div className="timeline-travel-controls" aria-label="시간선 이동">
                <button type="button" onClick={() => moveTimelineTravelPage(-1)} disabled={timelineTravelPage === 0}>
                  ← 과거로
                </button>
                <span>{timelineTravelPage === 0 ? "삶의 시작 쪽" : timelineTravelPage >= maxTimelineTravelPage ? "오늘 현재 쪽" : `${timelineTravelPage + 1}/${timelineTravelPageCount}`}</span>
                <button
                  type="button"
                  onClick={() => moveTimelineTravelPage(1)}
                  disabled={timelineTravelPage >= maxTimelineTravelPage}
                >
                  현재로 →
                </button>
              </div>
            ) : null}

            {!selectedPoint && (mode === "month" || mode === "day") ? (
              <div className="timeline-travel-controls timeline-unit-controls" aria-label={mode === "month" ? "연도 이동" : "월 이동"}>
                <button type="button" onClick={() => moveCurrentTimelineUnit(-1)} disabled={!canMoveCurrentTimelineUnit(-1)}>
                  {mode === "month" ? "← 이전 연도" : "← 이전 달"}
                </button>
                <button type="button" onClick={() => moveCurrentTimelineUnit(1)} disabled={!canMoveCurrentTimelineUnit(1)}>
                  {mode === "month" ? "다음 연도 →" : "다음 달 →"}
                </button>
              </div>
            ) : null}

            {mode === "day" && timelineView === "calendar" && selectedYear && selectedMonth ? (
              <CalendarView
                year={Number(selectedYear)}
                month={Number(selectedMonth)}
                points={points}
                archiveItems={datedItems}
                onSelect={(point) => {
                  setBackDestination(null);
                  setSelectedPoint(point);
                }}
                onMoveMonth={moveCalendarMonth}
                onChangeMonth={changeCalendarMonth}
              />
            ) : isLifeMapMode ? (
              <LifeMapView
                points={points}
                events={[]}
                categories={eventCategories}
                birthDate={profile?.birthDate ?? null}
                milestoneConfigs={lifeMilestones}
                showMilestones={settings.lifeMapMilestonesEnabled}
                showLifeRange={settings.lifeMapRangeEnabled}
                lifeRangeTargetAge={settings.lifeMapRangeTargetAge}
                onSelect={selectPoint}
                onOpenDate={openEventDate}
                onUpdateMilestones={setLifeMilestones}
                onToggleMilestones={(enabled) =>
                  setSettings((currentSettings) => ({ ...currentSettings, lifeMapMilestonesEnabled: enabled }))
                }
                onToggleLifeRange={(enabled) =>
                  setSettings((currentSettings) => ({ ...currentSettings, lifeMapRangeEnabled: enabled }))
                }
                onUpdateLifeRangeTargetAge={(targetAge) =>
                  setSettings((currentSettings) => ({ ...currentSettings, lifeMapRangeTargetAge: targetAge }))
                }
              />
            ) : (
              <div
                className={`timeline-wrap ${transitionDirection === "forward" ? "zoom-forward" : "zoom-backward"}`}
                data-drilling={drillTransition ? "true" : "false"}
                data-expanded={isExpandedYearTimeline ? "true" : "false"}
                data-mode={mode}
                data-can-drag={canDragTimeline ? "true" : "false"}
                data-dragging={isTimelineDragging ? "true" : "false"}
                data-tour-id="timeline-area"
                key={`${mode}-${selectedYear ?? "all"}-${selectedMonth ?? "all"}`}
                aria-label="LifeLine timeline"
                style={{ "--timeline-drag-offset": `${timelineDragOffset}px` } as CSSProperties}
                onPointerDown={handleTimelinePointerDown}
                onPointerMove={handleTimelinePointerMove}
                onPointerUp={handleTimelinePointerUp}
                onPointerCancel={resetTimelineDrag}
                onPointerLeave={(event) => {
                  if (timelineDragRef.current) resetTimelineDrag(event);
                }}
              >
                {directImportFlowState === "added" ? <span className="timeline-import-reaction" aria-hidden="true" /> : null}
                <svg className="timeline-ribbon-flow" viewBox="0 0 1200 120" preserveAspectRatio="none" aria-hidden="true">
                  <defs>
                    <filter id="timeline-ribbon-glow" x="-8%" y="-80%" width="116%" height="260%">
                      <feGaussianBlur stdDeviation="1.7" result="softGlow" />
                      <feMerge>
                        <feMergeNode in="softGlow" />
                        <feMergeNode in="SourceGraphic" />
                      </feMerge>
                    </filter>
                  </defs>
                  <path className="timeline-ribbon-strand strand-a" d="M -120 60 C 80 42, 230 78, 390 58 S 690 42, 850 60 S 1080 78, 1320 58" />
                  <path className="timeline-ribbon-strand strand-b" d="M -120 60 C 80 78, 230 42, 390 62 S 690 78, 850 60 S 1080 42, 1320 62" />
                  <path className="timeline-ribbon-strand strand-c" d="M -120 58 C 90 50, 250 70, 420 58 S 720 48, 880 60 S 1100 70, 1320 56" />
                  <path className="timeline-ribbon-strand strand-d" d="M -120 62 C 90 70, 250 50, 420 62 S 720 72, 880 60 S 1100 50, 1320 64" />
                </svg>
                <div className="horizon-line" />
                <div className="horizon-glow" />
                <span className="present-label" data-visible={shouldShowPresentLabel ? "true" : "false"}>오늘 / 현재</span>
                {mode === "year" || mode === "month" || mode === "day" ? (
                  <TimelineEventMarkers
                    events={displayLifeEvents}
                    categories={eventCategories}
                    points={points}
                    mode={mode}
                    selectedYear={selectedYear}
                    travelPage={isExpandedYearTimeline ? timelineTravelPage : 0}
                    travelPageCount={isExpandedYearTimeline ? timelineTravelPageCount : 1}
                    onOpenDate={openEventDate}
                  />
                ) : null}

                {points.map((point, index) => {
                  const displayPosition = isExpandedYearTimeline
                    ? getTimelineTravelPagePosition(index, points.length, timelineTravelPage)
                    : point.position;
                  const isPageVisible = isTimelineDisplayPositionVisible(displayPosition);

                  return (
                  <button
                    type="button"
                    className="time-signal"
                    data-side={point.side}
                    data-drill={getDrillState(point, drillTransition)}
                    data-unknown={point.isUnknown ? "true" : "false"}
                    data-birth={point.isBirth ? "true" : "false"}
                    data-heat={point.heatLevel}
                    data-has-music={point.kinds.includes("music") ? "true" : "false"}
                    data-page-visible={isPageVisible ? "true" : "false"}
                    data-search-state={getPointSearchState(point, quickSearchDateSet, isQuickSearchActive)}
                    data-hover-note={getPointHoverNote(point)}
                    ref={point.isBirth ? birthSignalRef : undefined}
                    key={point.id}
                    onClick={() => selectPoint(point)}
                    disabled={Boolean(drillTransition) || !isPageVisible || (point.count === 0 && !point.isBirth)}
                    style={{
                      left: `${displayPosition}%`,
                      "--signal-index": index,
                      "--stem-height": `${point.stemHeight}px`,
                      "--push-distance": `${getPushDistance(point, drillTransition)}px`
                    } as CSSProperties}
                    aria-label={getPointTitle(point)}
                  >
                    <span className="signal-stem" />
                    <span className="signal-core" />
                    {point.isBirth ? <span className="birth-mark">태어난 날</span> : null}
                    {point.kinds.length > 0 ? (
                      <span className="signal-kind-marks" aria-label={getKindMarkTitle(point.kinds)}>
                        {point.kinds.map((kind) => (
                          <span className="signal-kind-mark" data-kind={kind} key={kind} title={KIND_LABEL[kind]} />
                        ))}
                      </span>
                    ) : null}
                    <span className="signal-label">{point.label}</span>
                    <span className="signal-count">{point.isBirth ? "시작" : point.count || ""}</span>
                  </button>
                  );
                })}
              </div>
            )}

            {status ? <p className="status-line">{status}</p> : null}
            {startupNotice ? <p className="startup-status-line">{startupNotice}</p> : null}
          </>
        )}
      </section>
    </main>
    {introState === "intro" && profile ? (
      <BirthIntro profile={profile} birthOffset={introBirthOffset} onSkip={skipIntro} />
    ) : null}
    </>
  );
}

function EdgeFlowHints({ left, right }: { left: boolean; right: boolean }) {
  if (!left && !right) return null;
  const particles = Array.from({ length: 16 }, (_, index) => index);

  return (
    <div className="edge-flow-hints" data-left={left ? "true" : "false"} data-right={right ? "true" : "false"} aria-hidden="true">
      {left ? (
        <span className="edge-flow edge-flow-left">
          <span className="edge-beyond-glow" />
          {particles.map((particle) => (
            <i key={`left-${particle}`} />
          ))}
        </span>
      ) : null}
      {right ? (
        <span className="edge-flow edge-flow-right">
          <span className="edge-beyond-glow" />
          {particles.map((particle) => (
            <i key={`right-${particle}`} />
          ))}
        </span>
      ) : null}
    </div>
  );
}

function ProfileSetup({ onStart }: { onStart: (profile: LifeProfile) => void }) {
  const [name, setName] = useState("준식");
  const [birthDate, setBirthDate] = useState("1995-09-02");
  const [error, setError] = useState("");

  function submitProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedName = name.trim();

    if (!trimmedName || !birthDate) {
      setError("이름과 생년월일을 모두 적어주세요.");
      return;
    }

    onStart({ name: trimmedName, birthDate });
  }

  return (
    <main className="lifeline-stage onboarding-stage">
      <section className="profile-card">
        <p className="kicker">LifeLine Origin</p>
        <h1>너의 시간선이 시작되는 순간</h1>
        <p>이름과 생일을 넣으면, 그날에서부터 LifeLine이 펼쳐집니다.</p>

        <form onSubmit={submitProfile}>
          <label>
            <span>이름</span>
            <input value={name} onChange={(event) => setName(event.target.value)} placeholder="이름" />
          </label>
          <label>
            <span>생년월일</span>
            <input type="date" value={birthDate} onChange={(event) => setBirthDate(event.target.value)} />
          </label>
          {error ? <strong>{error}</strong> : null}
          <button type="submit">시간선 시작하기</button>
        </form>
      </section>
    </main>
  );
}

function QuickSearchBox({
  query,
  groups,
  isFocused,
  isLoading,
  onChange,
  onFocus,
  onClose,
  onClear,
  onOpenDate
}: {
  query: string;
  groups: QuickSearchDateGroup[];
  isFocused: boolean;
  isLoading: boolean;
  onChange: (query: string) => void;
  onFocus: () => void;
  onClose: () => void;
  onClear: () => void;
  onOpenDate: (date: string) => void;
}) {
  const trimmedQuery = query.trim();
  const shouldShowPanel = isFocused && trimmedQuery.length >= 2;

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      onClose();
      event.currentTarget.blur();
    }
  }

  return (
    <div
      className="quick-search"
      onPointerDown={(event) => event.stopPropagation()}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onClose();
      }}
    >
      <span className="quick-search-icon" aria-hidden="true" />
      <input
        value={query}
        onChange={(event) => onChange(event.target.value)}
        onFocus={onFocus}
        onKeyDown={handleKeyDown}
        placeholder="기억 검색"
        aria-label="기억 검색"
      />
      {query ? (
        <button type="button" onClick={onClear} aria-label="검색어 지우기">
          ×
        </button>
      ) : null}

      {shouldShowPanel ? (
        <aside className="quick-search-panel">
          <div>
            <strong>{isLoading ? "기억을 더듬는 중..." : `"${trimmedQuery}"가 남아 있는 날짜 ${groups.length.toLocaleString()}개`}</strong>
            <button type="button" onClick={onClose}>닫기</button>
          </div>
          {groups.slice(0, 8).map((group) => (
            <button type="button" key={group.date} onClick={() => onOpenDate(group.date)}>
              <b>{formatKoreanDate(group.date)}</b>
              <span>{summarizeQuickSearchGroup(group)}</span>
              <small>{getQuickSearchSnippet(group)}</small>
            </button>
          ))}
          {!isLoading && groups.length === 0 ? (
            <p>이 단어가 남아 있는 기록은 아직 없습니다. 다른 단어로 다시 찾아보세요.</p>
          ) : null}
          {groups.length > 8 ? <small>먼저 떠오른 날짜 8개만 보여줍니다.</small> : null}
        </aside>
      ) : null}
    </div>
  );
}

function BirthIntro({
  profile,
  birthOffset,
  onSkip
}: {
  profile: LifeProfile;
  birthOffset: { x: number; y: number };
  onSkip: () => void;
}) {
  const birthLabel = formatKoreanDate(profile.birthDate);

  return (
    <main
      className="lifeline-stage birth-intro-stage"
      style={
        {
          "--intro-birth-target-x": `${birthOffset.x}px`,
          "--intro-birth-target-y": `${birthOffset.y}px`
        } as CSSProperties
      }
    >
      <button type="button" className="intro-skip" onClick={onSkip}>
        건너뛰기
      </button>
      <div className="star-tunnel" aria-hidden="true">
        {Array.from({ length: 28 }).map((_, index) => (
          <span
            key={index}
            style={
              {
                "--star-top": `${18 + ((index * 19) % 64)}%`,
                "--star-left": `${14 + ((index * 31) % 74)}%`,
                "--star-delay": `${820 + index * 180}ms`,
                "--star-drift-x": `${((index % 7) - 3) * 18}px`,
                "--star-drift-y": `${((index % 5) - 2) * 14}px`
              } as CSSProperties
            }
          />
        ))}
      </div>
      <section className="birth-intro">
        <span className="origin-travel-point" aria-hidden="true" />
        <div className="birth-singularity">
          <i />
          <b />
        </div>
        <p className="kicker">{birthLabel}</p>
        <h1>{profile.name}의 시간</h1>
        <p className="birth-intro-caption">한 점에서 오른쪽으로 펼쳐집니다.</p>
      </section>
    </main>
  );
}

function TimelineEventMarkers({
  events,
  categories,
  points,
  mode,
  selectedYear,
  travelPage,
  travelPageCount,
  onOpenDate
}: {
  events: LifeEvent[];
  categories: BookmarkCategory[];
  points: TimelinePoint[];
  mode: TimelineMode;
  selectedYear: string | null;
  travelPage: number;
  travelPageCount: number;
  onOpenDate: (event: LifeEvent) => void;
}) {
  if (events.length === 0) return null;

  const markers = buildEventMarkers(events, points, mode, selectedYear);
  if (markers.length === 0) return null;

  const visiblePointPositions = points
    .map((point, index) => ({
      point,
      position: travelPageCount > 1 ? getTimelineTravelPagePosition(index, points.length, travelPage) : point.position
    }))
    .filter(({ position }) => isTimelineDisplayPositionVisible(position));

  const visibleMarkers = markers
    .map(({ event, position, side, tone }, index) => {
      const displayPosition =
        travelPageCount > 1 ? getTimelineTravelEventPosition(event, position, points, travelPage) : position;
      if (!isTimelineDisplayPositionVisible(displayPosition)) return null;
      const nearestPoint = visiblePointPositions.reduce<{ point: TimelinePoint; position: number } | null>((nearest, candidate) => {
        if (!nearest) return candidate;
        return Math.abs(candidate.position - displayPosition) < Math.abs(nearest.position - displayPosition) ? candidate : nearest;
      }, null);
      const displaySide =
        nearestPoint && Math.abs(nearestPoint.position - displayPosition) < 4.8
          ? nearestPoint.point.side === "down"
            ? "up"
            : "down"
          : side;

      return { event, position: displayPosition, side: displaySide, tone, index };
    })
    .filter(
      (marker): marker is {
        event: LifeEvent;
        position: number;
        side: "up" | "down";
        tone: "blue" | "green";
        index: number;
      } => Boolean(marker)
    )
    .slice(0, 8);

  return (
    <span className="event-marker-layer" aria-label="중요한 순간">
      {visibleMarkers.map(({ event, position, side, tone, index }) => {
        const category = getBookmarkCategory(event, categories);

        return (
          <span
            className="event-branch"
            data-importance={event.importance}
            data-index={index % 3}
            data-side={side}
            data-tone={tone}
            key={event.id}
            style={{ left: `${position}%`, "--event-index": index, "--event-color": category.color } as CSSProperties}
          >
            <i />
            <button type="button" className="event-branch-text" onClick={() => onOpenDate(event)}>
              <strong>{event.title}</strong>
              <small>{event.date.slice(5)} · {category.name}</small>
            </button>
          </span>
        );
      })}
    </span>
  );
}

function LifeMapView({
  points,
  events,
  categories,
  birthDate,
  milestoneConfigs,
  showMilestones,
  showLifeRange,
  lifeRangeTargetAge,
  onSelect,
  onOpenDate,
  onUpdateMilestones,
  onToggleMilestones,
  onToggleLifeRange,
  onUpdateLifeRangeTargetAge
}: {
  points: TimelinePoint[];
  events: LifeEvent[];
  categories: BookmarkCategory[];
  birthDate: string | null;
  milestoneConfigs: LifeMapMilestoneConfig[];
  showMilestones: boolean;
  showLifeRange: boolean;
  lifeRangeTargetAge: number;
  onSelect: (point: TimelinePoint) => void;
  onOpenDate: (event: LifeEvent) => void;
  onUpdateMilestones: (milestones: LifeMapMilestoneConfig[]) => void;
  onToggleMilestones: (enabled: boolean) => void;
  onToggleLifeRange: (enabled: boolean) => void;
  onUpdateLifeRangeTargetAge: (targetAge: number) => void;
}) {
  const [activeMilestoneId, setActiveMilestoneId] = useState<string | null>(null);
  const [isMilestoneManagerOpen, setIsMilestoneManagerOpen] = useState(false);
  const [isLifeMapOptionsOpen, setIsLifeMapOptionsOpen] = useState(false);
  const milestones = useMemo(() => buildLifeMapMilestones(birthDate, milestoneConfigs), [birthDate, milestoneConfigs]);
  const lifeRange = useMemo(() => buildLifeMapRange(birthDate, lifeRangeTargetAge), [birthDate, lifeRangeTargetAge]);
  const shouldShowLifeRange = showLifeRange && Boolean(lifeRange);
  const importantEvents = events
    .filter((event) => isFullDate(event.date) && event.scope !== "minor")
    .sort((left, right) => left.date.localeCompare(right.date));
  const eventsByYear = importantEvents.reduce<Map<string, LifeEvent[]>>((groups, event) => {
    const year = event.date.slice(0, 4);
    groups.set(year, [...(groups.get(year) ?? []), event]);
    return groups;
  }, new Map());

  function focusMilestone(milestoneId: string) {
    setActiveMilestoneId(milestoneId);
    window.setTimeout(() => {
      setActiveMilestoneId((currentId) => (currentId === milestoneId ? null : currentId));
    }, 1400);
  }

  return (
    <section className="life-map-view" aria-label="생애 지도">
      <div className="life-map-header">
        <span>Birth</span>
        <strong>생애 지도</strong>
        <div className="life-map-controls">
          <label className="life-map-milestone-toggle">
            <input
              type="checkbox"
              checked={showMilestones}
              onChange={(event) => onToggleMilestones(event.target.checked)}
            />
            <span>생애 이정표</span>
          </label>
          <label className="life-map-milestone-toggle">
            <input
              type="checkbox"
              checked={showLifeRange}
              onChange={(event) => onToggleLifeRange(event.target.checked)}
            />
            <span>생애 범위</span>
          </label>
          <button
            type="button"
            className="life-map-options-toggle"
            onClick={() => setIsLifeMapOptionsOpen(true)}
          >
            생애지도 옵션
          </button>
          <span>Now</span>
        </div>
      </div>
      {isLifeMapOptionsOpen ? (
        <LifeMapOptionsPanel
          birthDate={birthDate}
          lifeRangeTargetAge={lifeRangeTargetAge}
          onUpdateLifeRangeTargetAge={onUpdateLifeRangeTargetAge}
          onOpenMilestoneManager={() => {
            setIsLifeMapOptionsOpen(false);
            setIsMilestoneManagerOpen(true);
          }}
          onClose={() => setIsLifeMapOptionsOpen(false)}
        />
      ) : null}
      {isMilestoneManagerOpen ? (
        <LifeMapMilestoneManager
          birthDate={birthDate}
          milestones={milestoneConfigs}
          onChange={onUpdateMilestones}
          onClose={() => setIsMilestoneManagerOpen(false)}
        />
      ) : null}
      <div
        className="life-map-field"
        data-life-range={shouldShowLifeRange ? "true" : "false"}
        style={
          lifeRange
            ? ({
                "--life-now-position": `${lifeRange.nowPosition}%`
              } as CSSProperties)
            : undefined
        }
      >
        <span className="life-map-end-label life-map-end-label-birth">BIRTH</span>
        <span className="life-map-end-label life-map-end-label-now">NOW</span>
        <span className="life-map-thread" />
        {shouldShowLifeRange && lifeRange ? (
          <span className="life-map-range-layer" aria-label="생애 범위">
            <span className="life-map-range-future" style={{ left: `${lifeRange.nowPosition}%` } as CSSProperties} />
            <span className="life-map-range-marker life-map-range-marker-birth" style={{ left: "4%" }}>
              <i />
              <b>시작</b>
            </span>
            <span className="life-map-range-marker life-map-range-marker-now" style={{ left: `${lifeRange.nowPosition}%` }}>
              <i />
              <b>지금</b>
            </span>
            <span className="life-map-range-marker life-map-range-marker-hundred" style={{ left: "96%" }}>
              <i />
              <b>{lifeRange.targetAge}세 기준</b>
            </span>
            <span className="life-map-range-note">
              {lifeRange.targetAge}세 기준, 지금까지 지나온 시간 {lifeRange.progressPercent}%
            </span>
          </span>
        ) : null}
        {showMilestones && milestones.length > 0 ? (
          <span className="life-map-milestone-layer" aria-label="생애 이정표">
            {milestones.map((milestone, index) => {
              const position = getLifeMapDatePosition(points, milestone.date, shouldShowLifeRange ? lifeRange : null);
              if (position === null) return null;

              return (
                <button
                  type="button"
                  className="life-map-milestone"
                  data-kind={milestone.kind}
                  data-active={activeMilestoneId === milestone.id ? "true" : "false"}
                  key={milestone.id}
                  onClick={() => focusMilestone(milestone.id)}
                  style={
                    {
                      left: `${position}%`,
                      "--milestone-index": index,
                      "--milestone-lift": `${getLifeMapMilestoneLift(index)}px`
                    } as CSSProperties
                  }
                  aria-label={`${milestone.date} ${milestone.description}`}
                >
                  <i aria-hidden="true" />
                  <span>{milestone.label}</span>
                  <small>{milestone.description}</small>
                </button>
              );
            })}
          </span>
        ) : null}
        {points.map((point, index) => {
          const yearEvents = eventsByYear.get(point.id) ?? [];
          const shouldShowLabel =
            point.isBirth || point.heatLevel === "peak" || point.heatLevel === "high" || index % 5 === 0;

          return (
            <button
              type="button"
              className="life-map-star"
              data-birth={point.isBirth ? "true" : "false"}
              data-heat={point.heatLevel}
              data-show-label={shouldShowLabel ? "true" : "false"}
              disabled={point.count === 0 && !point.isBirth && yearEvents.length === 0}
              key={point.id}
              onClick={() => onSelect(point)}
              style={{
                left: `${getLifeMapPointPosition(point, shouldShowLifeRange ? lifeRange : null)}%`,
                top: `${getLifeMapStarTop(index, point)}%`,
                "--signal-index": index
              } as CSSProperties}
              aria-label={getPointTitle(point)}
            >
              {getLifeMapDustOffsets(point.heatLevel).map((offset, dustIndex) => (
                <em
                  aria-hidden="true"
                  className="life-map-dust"
                  key={dustIndex}
                  style={{
                    "--dust-x": `${offset.x}px`,
                    "--dust-y": `${offset.y}px`,
                    "--dust-size": `${offset.size}px`,
                    "--dust-delay": `${dustIndex * 70}ms`
                  } as CSSProperties}
                />
              ))}
              <i />
              <span>{point.label}</span>
              {yearEvents.length > 0 ? <b>{yearEvents.length}</b> : null}
            </button>
          );
        })}
        {importantEvents.slice(0, 14).map((event, index) => {
          const position = getLifeMapDatePosition(points, event.date, shouldShowLifeRange ? lifeRange : null);
          if (position === null) return null;
          const category = getBookmarkCategory(event, categories);

          return (
            <button
              type="button"
              className="life-map-event"
              data-importance={event.importance}
              key={event.id}
              onClick={() => onOpenDate(event)}
              style={{
                left: `${position}%`,
                "--event-index": index,
                "--event-line-length": `${getLifeMapEventLength(index)}px`,
                "--event-color": category.color
              } as CSSProperties}
              data-side={getLifeMapEventSide(index)}
              aria-label={`${event.date} ${event.title}`}
            >
              <i />
              <em aria-hidden="true" />
              <span>
                <strong>{event.title}</strong>
                <small>{formatEventDateShort(event.date)} · {category.name}</small>
              </span>
            </button>
          );
        })}
      </div>
      <p className="life-map-caption">
        흐린 빛은 비어 있던 해, 금빛은 기록이 머문 시간입니다.
      </p>
    </section>
  );
}

type LifeMapMilestoneForm = {
  name: string;
  type: LifeMapMilestoneBasis;
  value: string;
  isVisible: boolean;
};

const EMPTY_LIFE_MAP_MILESTONE_FORM: LifeMapMilestoneForm = {
  name: "",
  type: "age",
  value: "",
  isVisible: true
};

function LifeMapOptionsPanel({
  birthDate,
  lifeRangeTargetAge,
  onUpdateLifeRangeTargetAge,
  onOpenMilestoneManager,
  onClose
}: {
  birthDate: string | null;
  lifeRangeTargetAge: number;
  onUpdateLifeRangeTargetAge: (targetAge: number) => void;
  onOpenMilestoneManager: () => void;
  onClose: () => void;
}) {
  const currentAge = getCurrentAgeFromBirthDate(birthDate);
  const minimumAge = currentAge === null ? 1 : Math.max(1, currentAge);
  const [targetAgeInput, setTargetAgeInput] = useState(String(lifeRangeTargetAge));
  const [targetAgeError, setTargetAgeError] = useState("");

  useEffect(() => {
    setTargetAgeInput(String(lifeRangeTargetAge));
  }, [lifeRangeTargetAge]);

  useEffect(() => {
    function closeOnEscape(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }

    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  function commitTargetAge(value = targetAgeInput) {
    const parsedAge = Number.parseInt(value, 10);
    if (!Number.isFinite(parsedAge)) {
      setTargetAgeError("기준 나이는 숫자로 입력해 주세요.");
      return;
    }

    if (parsedAge < minimumAge) {
      setTargetAgeError(`현재 나이보다 작지 않게 ${minimumAge}세 이상으로 입력해 주세요.`);
      return;
    }

    if (parsedAge > 150) {
      setTargetAgeError("기준 나이는 150세 이하로 입력해 주세요.");
      return;
    }

    setTargetAgeError("");
    onUpdateLifeRangeTargetAge(parsedAge);
    setTargetAgeInput(String(parsedAge));
  }

  return (
    <div
      className="life-map-milestone-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="life-map-milestone-modal life-map-options-modal" role="dialog" aria-modal="true" aria-label="생애지도 옵션">
        <header>
          <div>
            <span>Life map options</span>
            <h3>생애지도 옵션</h3>
            <p>생애지도에서만 보이는 보조 기준선과 표시 방식을 조용히 조정합니다.</p>
          </div>
          <button type="button" className="panel-close" onClick={onClose} aria-label="닫기">×</button>
        </header>

        <div className="life-map-options-group">
          <div>
            <strong>생애 이정표</strong>
            <p>표시할 기준점을 추가하거나 실제 생애 흐름에 맞게 조정합니다.</p>
          </div>
          <button type="button" className="life-map-milestone-manage" onClick={onOpenMilestoneManager}>
            이정표 관리
          </button>
        </div>

        <div className="life-map-options-group">
          <div>
            <strong>생애 범위</strong>
            <p>생애 범위를 볼 때 기준이 되는 나이를 설정합니다.</p>
          </div>
          <label className="life-map-range-age-row">
            <span>생애 범위 기준 나이</span>
            <input
              type="number"
              min={minimumAge}
              max={150}
              value={targetAgeInput}
              onBlur={() => commitTargetAge()}
              onChange={(event) => {
                setTargetAgeInput(event.target.value.replace(/\D/g, "").slice(0, 3));
                setTargetAgeError("");
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") commitTargetAge();
              }}
            />
            <small>세</small>
          </label>
          {targetAgeError ? <p className="life-map-options-error">{targetAgeError}</p> : null}
        </div>
      </section>
    </div>
  );
}

function LifeMapMilestoneManager({
  birthDate,
  milestones,
  onChange,
  onClose
}: {
  birthDate: string | null;
  milestones: LifeMapMilestoneConfig[];
  onChange: (milestones: LifeMapMilestoneConfig[]) => void;
  onClose: () => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [form, setForm] = useState<LifeMapMilestoneForm>(EMPTY_LIFE_MAP_MILESTONE_FORM);
  const [error, setError] = useState("");

  useEffect(() => {
    function closeOnEscape(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }

    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  function resetForm() {
    setEditingId(null);
    setForm(EMPTY_LIFE_MAP_MILESTONE_FORM);
    setError("");
  }

  function editMilestone(milestone: LifeMapMilestoneConfig) {
    setPendingDeleteId(null);
    setEditingId(milestone.id);
    setForm({
      name: milestone.name,
      type: milestone.type,
      value: milestone.value,
      isVisible: milestone.isVisible
    });
    setError("");
  }

  function saveMilestone() {
    const validation = validateLifeMapMilestoneForm(form);
    if (validation) {
      setError(validation);
      return;
    }

    const now = new Date().toISOString();
    if (editingId) {
      onChange(normalizeLifeMapMilestones(milestones.map((milestone) => (
        milestone.id === editingId
          ? {
              ...milestone,
              name: form.name.trim(),
              type: form.type,
              value: normalizeLifeMapMilestoneValue(form.type, form.value),
              isVisible: form.isVisible,
              updatedAt: now
            }
          : milestone
      ))));
    } else {
      onChange(normalizeLifeMapMilestones([
        ...milestones,
        {
          id: `custom-${Date.now()}`,
          name: form.name.trim(),
          type: form.type,
          value: normalizeLifeMapMilestoneValue(form.type, form.value),
          kind: "custom",
          isDefault: false,
          isVisible: form.isVisible,
          createdAt: now,
          updatedAt: now
        }
      ]));
    }

    resetForm();
  }

  function removeMilestone(milestone: LifeMapMilestoneConfig) {
    if (pendingDeleteId !== milestone.id) {
      setPendingDeleteId(milestone.id);
      return;
    }
    const now = new Date().toISOString();
    onChange(normalizeLifeMapMilestones(
      milestone.isDefault
        ? milestones.map((candidate) => (
            candidate.id === milestone.id
              ? { ...candidate, isVisible: false, updatedAt: now }
              : candidate
          ))
        : milestones.filter((candidate) => candidate.id !== milestone.id)
    ));
    setPendingDeleteId(null);
    if (editingId === milestone.id) resetForm();
  }

  function toggleMilestoneVisibility(milestone: LifeMapMilestoneConfig) {
    const now = new Date().toISOString();
    onChange(normalizeLifeMapMilestones(milestones.map((candidate) => (
      candidate.id === milestone.id
        ? { ...candidate, isVisible: !candidate.isVisible, updatedAt: now }
        : candidate
    ))));
  }

  function restoreDefaultMilestones() {
    onChange(restoreDefaultLifeMapMilestones(milestones));
    resetForm();
  }

  const dateValueParts = splitLifeMapDateValue(form.value);

  function updateDateValuePart(part: "year" | "month" | "day", value: string) {
    const maxLength = part === "year" ? 4 : 2;
    const normalizedValue = value.replace(/\D/g, "").slice(0, maxLength);
    const nextParts = { ...dateValueParts, [part]: normalizedValue };
    setForm((current) => ({
      ...current,
      value: `${nextParts.year}-${nextParts.month}-${nextParts.day}`
    }));
  }

  return (
    <div
      className="life-map-milestone-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="life-map-milestone-modal" role="dialog" aria-modal="true" aria-label="생애 이정표 관리">
        <header>
          <div>
            <span>Life map markers</span>
            <h3>이정표 관리</h3>
            <p>생애지도에서만 보이는 조용한 기준점을 조정합니다.</p>
          </div>
          <button type="button" className="panel-close" onClick={onClose} aria-label="닫기">×</button>
        </header>

        <div className="life-map-milestone-list">
          {milestones.map((milestone) => {
            const date = resolveLifeMapMilestoneDate(birthDate, milestone, true);
            return (
              <article className="life-map-milestone-row" data-visible={milestone.isVisible ? "true" : "false"} key={milestone.id}>
                <div>
                  <strong>{milestone.name}</strong>
                  <small>{getLifeMapMilestoneBasisLabel(milestone)} · {date ? formatManagedMilestoneDate(date, milestone.type) : "날짜 계산 전"}</small>
                </div>
                <div className="life-map-milestone-row-actions">
                  <button type="button" onClick={() => toggleMilestoneVisibility(milestone)}>
                    {milestone.isVisible ? "표시" : "숨김"}
                  </button>
                  <button type="button" onClick={() => editMilestone(milestone)}>수정</button>
                  <button type="button" data-confirming={pendingDeleteId === milestone.id ? "true" : "false"} onClick={() => removeMilestone(milestone)}>
                    {pendingDeleteId === milestone.id ? "확인" : milestone.isDefault ? "숨김" : "삭제"}
                  </button>
                </div>
              </article>
            );
          })}
        </div>

        <div className="life-map-milestone-editor">
          <strong>{editingId ? "이정표 수정" : "새 이정표 추가"}</strong>
          <label>
            이름
            <input
              value={form.name}
              onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
              placeholder="대학교 입학 무렵"
            />
          </label>
          <label>
            기준 방식
            <select
              value={form.type}
              onChange={(event) => setForm((current) => ({ ...current, type: event.target.value as LifeMapMilestoneBasis, value: "" }))}
            >
              <option value="age">나이 기준</option>
              <option value="date">날짜 기준</option>
              <option value="year">연도 기준</option>
            </select>
          </label>
          <label>
            기준값
            {form.type === "date" ? (
              <div className="life-map-milestone-date-grid">
                <input
                  value={dateValueParts.year}
                  inputMode="numeric"
                  maxLength={4}
                  onChange={(event) => updateDateValuePart("year", event.target.value)}
                  placeholder="YYYY"
                  aria-label="연도"
                />
                <input
                  value={dateValueParts.month}
                  inputMode="numeric"
                  maxLength={2}
                  onChange={(event) => updateDateValuePart("month", event.target.value)}
                  placeholder="MM"
                  aria-label="월"
                />
                <input
                  value={dateValueParts.day}
                  inputMode="numeric"
                  maxLength={2}
                  onChange={(event) => updateDateValuePart("day", event.target.value)}
                  placeholder="DD"
                  aria-label="일"
                />
              </div>
            ) : (
              <input
                value={form.value}
                inputMode="numeric"
                onChange={(event) => setForm((current) => ({ ...current, value: event.target.value }))}
                placeholder={form.type === "age" ? "25" : "2020"}
              />
            )}
          </label>
          <label className="life-map-milestone-visible-check">
            <input
              type="checkbox"
              checked={form.isVisible}
              onChange={(event) => setForm((current) => ({ ...current, isVisible: event.target.checked }))}
            />
            생애지도에 표시
          </label>
          {error ? <p className="life-map-milestone-error">{error}</p> : null}
          <div className="life-map-milestone-editor-actions">
            <button type="button" onClick={saveMilestone}>{editingId ? "저장" : "추가"}</button>
            <button type="button" onClick={resetForm}>비우기</button>
            <button type="button" onClick={restoreDefaultMilestones}>기본 이정표 복원</button>
          </div>
        </div>
      </section>
    </div>
  );
}

function UnknownDock({ items, onOpen }: { items: ArchiveItem[]; onOpen: () => void }) {
  return (
    <button type="button" className="unknown-dock unknown-dock-labeled" data-tour-id="unknown-files" onClick={onOpen} aria-label="미확인 파일" title="미확인 파일">
      <img src={BUTTON_ICON_PATHS.unknownFile} alt="" aria-hidden="true" />
      <span>미확인 파일</span>
      <strong>{items.length.toLocaleString()}</strong>
    </button>
  );
}

function UnknownFilesPanel({
  items,
  onClose,
  onClassifyItem,
  onRequestDelete
}: {
  items: ArchiveItem[];
  onClose: () => void;
  onClassifyItem: (item: ArchiveItem, kind: ArchiveKind, date: string) => void;
  onRequestDelete: (items: ArchiveItem[]) => void;
}) {
  const groups = useMemo(() => getUnknownFileGroups(items), [items]);
  const [activeGroupKey, setActiveGroupKey] = useState(groups[0]?.key ?? "");

  useEffect(() => {
    setActiveGroupKey((currentKey) => (groups.some((group) => group.key === currentKey) ? currentKey : groups[0]?.key ?? ""));
  }, [groups]);

  const activeGroup = groups.find((group) => group.key === activeGroupKey);

  return (
    <div className="filter-backdrop" onPointerDown={onClose}>
      <section className="filter-panel unknown-files-panel" aria-label="미확인 파일" onPointerDown={(event) => event.stopPropagation()}>
        <div className="filter-panel-head">
          <div>
            <p className="kicker">UNKNOWN</p>
            <h2>미확인 파일</h2>
            <p>날짜를 찾지 못한 파일을 형식별로 모았습니다.</p>
          </div>
          <button type="button" onClick={onClose}>
            닫기
          </button>
        </div>

        <div className="unknown-type-grid">
          {groups.map((group) => (
            <button
              type="button"
              className={activeGroupKey === group.key ? "active" : ""}
              key={group.key}
              onClick={() => setActiveGroupKey(group.key)}
            >
              <strong>{group.label}</strong>
              <span>{group.items.length.toLocaleString()}개</span>
            </button>
          ))}
          {groups.length === 0 ? <p>미확인 파일이 없습니다.</p> : null}
        </div>

        {activeGroup ? (
          <div className="unknown-file-list">
            <h3>
              {activeGroup.label}
              <span>{activeGroup.items.length.toLocaleString()}개</span>
            </h3>
            <div className="scan-log-list">
              {activeGroup.items.map((item) => (
                <article key={item.path}>
                  <b>{item.name}</b>
                  <span>{formatBytes(item.size)} · {item.source_path}</span>
                  <div className="tool-actions">
                    <button type="button" onClick={() => openOriginal(item)}>원본 열기</button>
                    <button type="button" onClick={() => revealOriginal(item)}>폴더에서 보기</button>
                    <button type="button" className="danger-button" onClick={() => onRequestDelete([item])}>앱에서만 삭제</button>
                  </div>
                  <UnknownFileClassifier item={item} onApply={onClassifyItem} />
                </article>
              ))}
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}

function UnknownFileClassifier({
  item,
  onApply
}: {
  item: ArchiveItem;
  onApply: (item: ArchiveItem, kind: ArchiveKind, date: string) => void;
}) {
  const [kind, setKind] = useState<ArchiveKind>("photo");
  const [date, setDate] = useState("");

  return (
    <div className="unknown-classifier">
      <label>
        <span>종류</span>
        <select value={kind} onChange={(event) => setKind(event.target.value as ArchiveKind)}>
          <option value="photo">사진</option>
          <option value="video">영상</option>
          <option value="diary">일기</option>
          <option value="text">텍스트</option>
          <option value="music">음악</option>
          <option value="calendar">일정</option>
          <option value="location">위치</option>
          <option value="other">기타</option>
        </select>
      </label>
      <label>
        <span>날짜</span>
        <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
      </label>
      <button type="button" onClick={() => onApply(item, kind, date)}>
        이 날짜로 분류
      </button>
    </div>
  );
}

function TodayMemoryDock({ count, onOpen }: { count: number; onOpen: () => void }) {
  return (
    <button type="button" className="today-memory-dock" data-tour-id="today-memory" onClick={onOpen}>
      <span>오늘의 기억</span>
      <strong>{count.toLocaleString()}</strong>
    </button>
  );
}

function TodayMemoriesPanel({
  memories,
  onClose,
  onOpenItem
}: {
  memories: ArchiveItem[];
  onClose: () => void;
  onOpenItem: (item: ArchiveItem) => void;
}) {
  const memoryGroups = useMemo(() => groupTodayMemoriesByYearsAgo(memories), [memories]);

  return (
    <div className="filter-backdrop" onPointerDown={onClose}>
      <section className="filter-panel today-memory-panel" aria-label="오늘의 기억" onPointerDown={(event) => event.stopPropagation()}>
        <div className="filter-panel-head">
          <div>
            <p className="kicker">MEMORY</p>
            <h2>오늘의 기억</h2>
            <p>오늘이라는 날짜에 겹쳐진 지난 시간들.</p>
          </div>
          <button type="button" onClick={onClose}>
            닫기
          </button>
        </div>

        <div className="today-memory-year-buttons">
          {memoryGroups.map((group) => (
            <button
              type="button"
              key={group.key}
              onClick={() => onOpenItem(group.items[0])}
            >
              <strong>{group.label}</strong>
              <span>{formatKoreanDate(group.date)}</span>
              <small>{summarizeTodayMemoryItems(group.items)}</small>
            </button>
          ))}
          {memories.length === 0 ? <p>오늘과 같은 날짜에 남아 있는 지난 기록은 아직 없습니다.</p> : null}
        </div>
      </section>
    </div>
  );
}

function LifeStatsPanel({
  stats,
  events,
  categories,
  onClose,
  onOpenTarget,
  onOpenEvent
}: {
  stats: LifeStatsCard[];
  events: LifeEvent[];
  categories: BookmarkCategory[];
  onClose: () => void;
  onOpenTarget: (target: LifeStatsTarget) => void;
  onOpenEvent: (event: LifeEvent) => void;
}) {
  const sortedEvents = [...events].sort((left, right) => right.date.localeCompare(left.date));

  return (
    <div className="filter-backdrop" onPointerDown={onClose}>
      <section className="filter-panel stats-panel" aria-label="내 시간의 흔적" onPointerDown={(event) => event.stopPropagation()}>
        <div className="filter-panel-head">
          <div>
            <p className="kicker">TRACE</p>
            <h2>내 시간의 흔적</h2>
            <p>숫자보다는, 유난히 빛이 오래 머문 순간들을 조용히 모았습니다.</p>
          </div>
          <button type="button" onClick={onClose}>
            닫기
          </button>
        </div>

        <div className="stats-card-grid">
          {stats.map((card) => (
            <button
              type="button"
              className="stats-card"
              data-tone={card.tone}
              key={card.id}
              onClick={() => card.target && onOpenTarget(card.target)}
              disabled={!card.target}
            >
              <span>{card.title}</span>
              <strong>{card.value}</strong>
              <small>{card.note}</small>
            </button>
          ))}
        </div>

        {stats.length === 0 ? (
          <p className="stats-empty">아직 통계로 묶을 만큼의 기록이 충분하지 않습니다.</p>
        ) : null}

        <section className="stats-bookmark-section">
          <div>
            <p className="kicker">BOOKMARKS</p>
            <h3>중요한 날</h3>
          </div>
          <div className="stats-bookmark-list">
            {sortedEvents.slice(0, 12).map((event) => {
              const category = getBookmarkCategory(event, categories);

              return (
                <button
                  type="button"
                  key={event.id}
                  style={{ "--category-color": category.color } as CSSProperties}
                  onClick={() => onOpenEvent(event)}
                >
                  <i className="event-category-dot" aria-hidden="true" />
                  <b>{event.title}</b>
                  <span>{formatKoreanDate(event.date)} · {category.name}</span>
                  {event.description ? <small>{event.description}</small> : null}
                </button>
              );
            })}
            {sortedEvents.length === 0 ? <p>아직 중요한 날이 없습니다.</p> : null}
          </div>
        </section>
      </section>
    </div>
  );
}

function DeleteConfirmModal({
  items,
  onCancel,
  onConfirm
}: {
  items: ArchiveItem[];
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [isDeleting, setIsDeleting] = useState(false);
  const sourceCount = getUniqueSourcePaths(items).length;

  async function submitDelete() {
    setIsDeleting(true);
    try {
      await onConfirm();
    } finally {
      setIsDeleting(false);
    }
  }

  return (
    <div className="filter-backdrop" onPointerDown={onCancel}>
      <section className="filter-panel delete-panel" aria-label="파일 삭제 확인" onPointerDown={(event) => event.stopPropagation()}>
        <div className="filter-panel-head">
          <div>
            <p className="kicker">DELETE</p>
            <h2>목록에서 제거</h2>
            <p>{sourceCount.toLocaleString()}개의 파일 기록을 LifeLine 목록에서만 제거합니다.</p>
          </div>
          <button type="button" onClick={onCancel} disabled={isDeleting}>
            닫기
          </button>
        </div>

        <p className="delete-safe-note">안전하게 원본 파일은 절대 삭제하지 않습니다. 다시 필요하면 폴더를 재스캔해서 복구할 수 있습니다.</p>

        <div className="filter-panel-foot">
          <span>{items.slice(0, 2).map((item) => item.name).join(", ")}{items.length > 2 ? " 외" : ""}</span>
          <div>
            <button type="button" className="ghost-button" onClick={onCancel} disabled={isDeleting}>
              취소
            </button>
            <button type="button" onClick={submitDelete} disabled={isDeleting}>
              {isDeleting ? "처리 중..." : "앱에서만 제거"}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

function FilterPanel({
  filter,
  presets,
  itemCount,
  detailTargetOptions,
  searchQuery,
  searchHits,
  searchItems,
  isSearchLoading,
  searchError,
  onChange,
  onSearchChange,
  onOpenItem,
  onSavePreset,
  onLoadPreset,
  onRemovePreset,
  onClose,
  onApply,
  onReset
}: {
  filter: ArchiveFilter;
  presets: FilterPreset[];
  itemCount: number;
  detailTargetOptions: FilterDetailTargetOption[];
  searchQuery: string;
  searchHits: ArchiveSearchHit[];
  searchItems: ArchiveItem[];
  isSearchLoading: boolean;
  searchError: string | null;
  onChange: (filter: ArchiveFilter) => void;
  onSearchChange: (query: string) => void;
  onOpenItem: (item: ArchiveItem) => void;
  onSavePreset: (name: string) => void;
  onLoadPreset: (presetId: string) => void;
  onRemovePreset: (presetId: string) => void;
  onClose: () => void;
  onApply: () => void;
  onReset: () => void;
}) {
  const [presetName, setPresetName] = useState("");
  const itemByPath = useMemo(() => new Map(searchItems.map((item) => [item.path, item])), [searchItems]);
  const searchGroups = useMemo(
    () => groupSearchHitsByDate(searchHits, itemByPath),
    [itemByPath, searchHits]
  );
  const availableDetailTargets = useMemo(
    () => getAvailableFilterDetailTargets(filter.kind, detailTargetOptions),
    [detailTargetOptions, filter.kind]
  );
  const activeDetailTarget = detailTargetOptions.find((option) => option.key === filter.detailTarget);
  const activeDetailTargets = filter.detailTargets
    .map((key) => detailTargetOptions.find((option) => option.key === key))
    .filter((option): option is FilterDetailTargetOption => Boolean(option));

  function updateFilter(partial: Partial<ArchiveFilter>) {
    onChange({ ...filter, ...partial });
  }

  function addDetailTarget() {
    if (!filter.detailTarget || filter.detailTargets.includes(filter.detailTarget)) return;
    updateFilter({ detailTargets: [...filter.detailTargets, filter.detailTarget], detailTarget: "" });
  }

  function removeDetailTarget(targetKey: string) {
    updateFilter({
      detailTargets: filter.detailTargets.filter((key) => key !== targetKey),
      detailTarget: filter.detailTarget === targetKey ? "" : filter.detailTarget
    });
  }

  function submitPreset() {
    const name = presetName.trim();
    if (!name) return;
    onSavePreset(name);
    setPresetName("");
  }

  return (
    <div className="filter-backdrop" onPointerDown={onClose}>
      <section className="filter-panel" aria-label="타임라인 필터" onPointerDown={(event) => event.stopPropagation()}>
        <div className="filter-panel-head">
          <div>
            <p className="kicker">FILTER</p>
            <h2>필터</h2>
            <p>시간선에 보여줄 기록만 조용히 남겨둡니다.</p>
          </div>
          <button type="button" onClick={onClose}>
            닫기
          </button>
        </div>

        <div className="filter-grid">
          <label className="filter-field filter-search-field">
            <span>내용 검색</span>
            <input
              value={searchQuery}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder="파일명, 일기, PDF, 채팅, 텍스트 안에서 찾기"
            />
          </label>

          <label className="filter-field">
            <span>기록 종류</span>
            <span className="select-shell">
              <select
                value={filter.kind}
                onChange={(event) => updateFilter({ kind: event.target.value as ArchiveKind | "all", detailTarget: "", detailTargets: [] })}
              >
                <option value="all">전체</option>
                <option value="photo">사진</option>
                <option value="video">영상</option>
                <option value="diary">일기</option>
                <option value="chat">채팅</option>
                <option value="text">텍스트</option>
                <option value="music">음악</option>
                <option value="calendar">일정</option>
                <option value="location">위치</option>
                <option value="other">기타</option>
                <option value="unknown">미확인</option>
              </select>
            </span>
          </label>

          <label className="filter-field">
            <span>날짜 지정</span>
            <span className="select-shell">
              <select
                value={filter.dateMode}
                onChange={(event) => updateFilter({ dateMode: event.target.value as DateFilterMode })}
              >
                <option value="all">전체 기간</option>
                <option value="this-year">올해</option>
                <option value="recent-year">최근 1년</option>
                <option value="year">연도 선택</option>
                <option value="month">월 선택</option>
                <option value="custom">직접 입력</option>
              </select>
            </span>
          </label>

          {availableDetailTargets.length > 0 ? (
            <label className="filter-field">
              <span>세부 대상</span>
              <span className="select-shell">
                <select
                  value={filter.detailTarget}
                  onChange={(event) => updateFilter({ detailTarget: event.target.value })}
                >
                  <option value="">
                    {filter.kind === "chat" ? "전체 채팅" : "전체 대화 대상"}
                  </option>
                  {availableDetailTargets.map((target) => (
                    <option value={target.key} key={target.key}>
                      {target.platform === "kakao" ? "카카오톡 · " : "디스코드 · "}
                      {target.label} ({target.count.toLocaleString()}개)
                    </option>
                  ))}
                </select>
              </span>
              <button type="button" className="filter-target-add-button" onClick={addDetailTarget} disabled={!filter.detailTarget || filter.detailTargets.includes(filter.detailTarget)}>
                대상 추가
              </button>
            </label>
          ) : null}

          {filter.dateMode === "year" ? (
            <label className="filter-field">
              <span>연도</span>
              <input
                inputMode="numeric"
                maxLength={4}
                value={filter.year}
                onChange={(event) => updateFilter({ year: event.target.value.replace(/\D/g, "").slice(0, 4) })}
                placeholder="예: 2026"
              />
            </label>
          ) : null}

          {filter.dateMode === "month" ? (
            <label className="filter-field">
              <span>월</span>
              <input
                type="month"
                value={filter.month}
                onChange={(event) => updateFilter({ month: event.target.value })}
              />
            </label>
          ) : null}

          {filter.dateMode === "custom" ? (
            <>
              <label className="filter-field">
                <span>시작일</span>
                <input
                  type="date"
                  value={filter.startDate}
                  onChange={(event) => updateFilter({ startDate: event.target.value })}
                />
              </label>
              <label className="filter-field">
                <span>종료일</span>
                <input
                  type="date"
                  value={filter.endDate}
                  onChange={(event) => updateFilter({ endDate: event.target.value })}
                />
              </label>
            </>
          ) : null}
        </div>

        <div className="filter-preset-panel">
          <div className="filter-preset-head">
            <div>
              <strong>필터 프리셋</strong>
              <span>자주 쓰는 조건을 저장해두고 다시 불러옵니다.</span>
            </div>
          </div>
          <div className="filter-preset-actions">
            <input
              value={presetName}
              onChange={(event) => setPresetName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") submitPreset();
              }}
              placeholder="예: 하은이 카카오톡"
            />
            <button type="button" onClick={submitPreset} disabled={!presetName.trim()}>
              현재 필터 저장
            </button>
          </div>
          {presets.length > 0 ? (
            <div className="filter-preset-list" aria-label="저장된 필터 프리셋">
              {presets.map((preset) => (
                <div className="filter-preset-item" key={preset.id}>
                  <button type="button" onClick={() => onLoadPreset(preset.id)}>
                    <b>{preset.name}</b>
                    <small>{summarizeFilterPreset(preset, detailTargetOptions)}</small>
                  </button>
                  <button
                    type="button"
                    className="filter-preset-delete"
                    onClick={() => onRemovePreset(preset.id)}
                    aria-label={`${preset.name} 프리셋 삭제`}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="filter-preset-empty">아직 저장된 필터가 없습니다.</p>
          )}
        </div>

        <div className="filter-search-results">
          <div>
            <strong>검색 결과</strong>
            <span>
              {searchQuery.trim().length < 2
                ? "두 글자 이상 입력하면 저장된 인덱스에서 찾습니다."
                : isSearchLoading
                  ? "검색 중..."
                  : `${searchGroups.length.toLocaleString()}개 날짜 발견`}
            </span>
          </div>
          {filter.kind !== "all" || filter.detailTargets.length > 0 || filter.detailTarget || filter.searchQuery ? (
            <p className="filter-active-summary">
              {summarizeActiveFilter(filter, activeDetailTargets[0] ?? activeDetailTarget, itemCount)}
            </p>
          ) : null}
          {activeDetailTargets.length > 0 ? (
            <div className="filter-chip-row" aria-label="적용 중인 세부 대상">
              {activeDetailTargets.map((target) => (
                <button type="button" key={target.key} onClick={() => removeDetailTarget(target.key)}>
                  {target.platform === "kakao" ? "카카오톡" : "디스코드"}: {target.label}
                  <span aria-hidden="true">×</span>
                </button>
              ))}
            </div>
          ) : null}
          {searchError ? <p>{searchError}</p> : null}
          <div className="tool-result-list">
            {searchGroups.slice(0, 30).map((group) => {
              return (
                <button type="button" key={group.date} onClick={() => onOpenItem(group.items[0])}>
                  <b>{group.date === "unknown" ? "날짜 미확인" : group.date}</b>
                  <span>기록 {group.items.length.toLocaleString()}개 · 매칭 {group.hits.length.toLocaleString()}개</span>
                  <small>{group.hits.slice(0, 3).map((hit) => `${hit.matched_in}: ${hit.snippet}`).join(" / ")}</small>
                </button>
              );
            })}
          </div>
        </div>

        <div className="filter-panel-foot">
          <span>{itemCount.toLocaleString()}개의 기록이 표시됩니다.</span>
          <div>
            <button type="button" className="ghost-button" onClick={onReset}>
              초기화
            </button>
            <button type="button" onClick={onApply}>
              적용
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

function SettingsPanel({
  settings,
  items,
  scannedFolders,
  scanLog,
  duplicateGroups,
  recordTags,
  removedRecords,
  directImports,
  onClose,
  onSettingsChange,
  onExportBackup,
  onImportBackup,
  onImportCalendarIcs,
  onImportSupportedFiles,
  onShowDatabasePath,
  onOpenItem,
  onClearScanLog,
  onRestoreRemovedBatch,
  onRestoreAllRemovedRecords,
  onRemoveDirectImport,
  onReplayIntro,
  onResetApp,
  onTestSound
}: {
  settings: AppSettings;
  items: ArchiveItem[];
  scannedFolders: string[];
  scanLog: ScanLogEntry[];
  duplicateGroups: DuplicateGroup[];
  recordTags: RecordTagMap;
  removedRecords: RemovedRecordBatch[];
  directImports: DirectImportRecord[];
  onClose: () => void;
  onSettingsChange: (settings: Partial<AppSettings>) => void;
  onExportBackup: () => void;
  onImportBackup: () => void;
  onImportCalendarIcs: () => void;
  onImportSupportedFiles: (format: SupportedFileFormat, mode?: "file" | "directory") => void;
  onShowDatabasePath: () => void;
  onOpenItem: (item: ArchiveItem) => void;
  onClearScanLog: () => void;
  onRestoreRemovedBatch: (batchId: string) => void;
  onRestoreAllRemovedRecords: () => void;
  onRemoveDirectImport: (importId: string) => void;
  onReplayIntro: () => void;
  onResetApp: () => void;
  onTestSound: (path: string, volume?: number) => void;
}) {
  const [diaryPatternText, setDiaryPatternText] = useState(settings.diaryPatterns.join("\n"));
  const [selectedSupportedFormatId, setSelectedSupportedFormatId] = useState("photo");
  const [editingShortcut, setEditingShortcut] = useState<KeyboardShortcutAction | null>(null);
  const [shortcutMessage, setShortcutMessage] = useState("");

  useEffect(() => {
    setDiaryPatternText(settings.diaryPatterns.join("\n"));
  }, [settings.diaryPatterns]);

  function applyDiaryPatterns() {
    const patterns = parseDiaryPatternText(diaryPatternText);
    onSettingsChange({ diaryPatterns: patterns.length > 0 ? patterns : DEFAULT_DIARY_PATTERNS });
  }

  useEffect(() => {
    if (!editingShortcut) return;
    const action = editingShortcut;

    function handleShortcutCapture(event: globalThis.KeyboardEvent) {
      event.preventDefault();
      event.stopPropagation();

      if (event.key === "Escape") {
        setEditingShortcut(null);
        setShortcutMessage("");
        return;
      }

      const nextKey = normalizeShortcutKey(event.key);
      if (!nextKey || nextKey === "Process" || nextKey === "Unidentified") {
        setShortcutMessage("인식할 수 없는 키입니다. 다른 키를 눌러주세요.");
        return;
      }

      if (hasDuplicateShortcut(settings.keyboardShortcuts, action, nextKey)) {
        setShortcutMessage("이미 다른 기능에 사용 중인 키입니다.");
        return;
      }

      onSettingsChange({
        keyboardShortcuts: {
          ...settings.keyboardShortcuts,
          [action]: nextKey
        }
      });
      setShortcutMessage(`${KEYBOARD_SHORTCUT_LABELS[action]} 단축키를 ${formatShortcutKey(nextKey)}로 변경했습니다.`);
      setEditingShortcut(null);
    }

    window.addEventListener("keydown", handleShortcutCapture, true);
    return () => window.removeEventListener("keydown", handleShortcutCapture, true);
  }, [editingShortcut, onSettingsChange, settings.keyboardShortcuts]);

  function resetKeyboardShortcuts() {
    onSettingsChange({ keyboardShortcuts: DEFAULT_SETTINGS.keyboardShortcuts });
    setEditingShortcut(null);
    setShortcutMessage("키보드 단축키를 기본값으로 되돌렸습니다.");
  }

  return (
    <div className="filter-backdrop" onPointerDown={onClose}>
      <section className="filter-panel settings-panel" aria-label="LifeLine 설정" onPointerDown={(event) => event.stopPropagation()}>
        <div className="filter-panel-head">
          <div>
            <p className="kicker">SETTINGS</p>
            <h2>설정</h2>
            <p>백업, 검색, 스캔 로그와 앱 설정을 관리합니다.</p>
          </div>
          <button type="button" onClick={onClose}>
            닫기
          </button>
        </div>

        <div className="settings-accordion">
          <SettingsSection
            title="데이터 관리"
            description="백업, 복원, 초기화"
            render={() => (
              <>
                <section className="tool-card">
                  <strong>백업 / 복원</strong>
                  <p>DB에 저장된 기록과 설정을 JSON 백업으로 내보내거나 되돌립니다.</p>
                  <div className="tool-actions">
                    <button type="button" onClick={onExportBackup}>백업 저장</button>
                    <button type="button" onClick={onImportBackup}>백업 복원</button>
                  </div>
                </section>

                <section className="tool-card reset-card">
                  <strong>완전 초기화</strong>
                  <p>프로필, 적용 폴더, 스캔 기록, 설정, 태그, 중요 날짜를 모두 처음 상태로 되돌립니다. 원본 파일은 삭제하지 않습니다.</p>
                  <div className="tool-actions">
                    <button type="button" className="danger-button" onClick={onResetApp}>
                      LifeLine 초기화
                    </button>
                  </div>
                </section>
              </>
            )}
          />

          <SettingsSection
            title="기본 설정"
            description="인트로, 사운드, 움직임"
            defaultOpen={true}
            render={() => (
              <section className="tool-card tool-card-wide basic-settings-card">
                <strong>설정</strong>
                <label className="tool-check">
                  <input
                    type="checkbox"
                    checked={settings.soundEnabled}
                    onChange={(event) => onSettingsChange({ soundEnabled: event.target.checked })}
                  />
                  효과음 켜기
                </label>
                <label>
                  볼륨
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                    value={settings.soundVolume}
                    onChange={(event) => onSettingsChange({ soundVolume: Number(event.target.value) })}
                  />
                </label>
                <label className="tool-check">
                  <input
                    type="checkbox"
                    checked={settings.introSoundEnabled}
                    onChange={(event) => onSettingsChange({ introSoundEnabled: event.target.checked })}
                  />
                  인트로 사운드
                </label>
                <label className="tool-check">
                  <input
                    type="checkbox"
                    checked={settings.hoverSoundEnabled}
                    onChange={(event) => onSettingsChange({ hoverSoundEnabled: event.target.checked })}
                  />
                  Hover 잔향
                </label>
                <label className="tool-check">
                  <input
                    type="checkbox"
                    checked={settings.ambientEnabled}
                    onChange={(event) => onSettingsChange({ ambientEnabled: event.target.checked })}
                  />
                  생애지도 ambience
                </label>
                <label>
                  Ambience 볼륨
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                    value={settings.ambientVolume}
                    onChange={(event) => onSettingsChange({ ambientVolume: Number(event.target.value) })}
                  />
                </label>
                <div className="tool-actions">
                  <button type="button" onClick={() => onTestSound(SOUND_PATHS.timelineClick, 0.34)}>클릭음 테스트</button>
                  <button type="button" onClick={() => onTestSound(SOUND_PATHS.timelineSelect, 0.42)}>선택음 테스트</button>
                  <button type="button" onClick={() => onTestSound(SOUND_PATHS.timelineMove, 0.46)}>이동음 테스트</button>
                </div>
                <label className="tool-check">
                  <input
                    type="checkbox"
                    checked={settings.showIntroOnLaunch}
                    onChange={(event) => onSettingsChange({ showIntroOnLaunch: event.target.checked })}
                  />
                  시작할 때 인트로 보기
                </label>
                <label className="tool-check privacy-mode-toggle">
                  <input
                    type="checkbox"
                    checked={settings.privacyModeEnabled}
                    onChange={(event) => onSettingsChange({ privacyModeEnabled: event.target.checked })}
                  />
                  <span>
                    개인정보 모드
                    <small>켜면 민감한 기록을 흐리게 표시합니다.</small>
                  </span>
                </label>
                <label>
                  움직임 효과
                  <select
                    value={settings.motionLevel}
                    onChange={(event) => onSettingsChange({ motionLevel: event.target.value as MotionLevel })}
                  >
                    <option value="full">Full - 빛결과 호흡감 켜기</option>
                    <option value="reduced">Reduced - 은은하게 줄이기</option>
                    <option value="off">Off - 반복 움직임 끄기</option>
                  </select>
                </label>
                <div className="tool-actions">
                  <button type="button" onClick={onReplayIntro}>인트로 다시 보기</button>
                  <button type="button" onClick={onShowDatabasePath}>DB 위치 보기</button>
                </div>
              </section>
            )}
          />
          <SettingsSection
            title="키보드 단축키"
            description="방향키, 뒤로가기, 팝업 닫기"
            render={() => (
              <section className="tool-card tool-card-wide shortcut-settings-card">
                <strong>키보드 단축키</strong>
                <p>입력창에 커서가 있을 때는 단축키가 동작하지 않습니다. 변경 중에는 원하는 키를 한 번 눌러 저장하세요.</p>
                <div className="shortcut-settings-list">
                  {KEYBOARD_SHORTCUT_ORDER.map((action) => (
                    <article key={action} className={editingShortcut === action ? "is-recording" : ""}>
                      <div>
                        <b>{KEYBOARD_SHORTCUT_LABELS[action]}</b>
                        <span>{editingShortcut === action ? "새 키를 입력하세요. Esc는 취소입니다." : `${formatShortcutKey(settings.keyboardShortcuts[action])} 키 사용 중`}</span>
                      </div>
                      <kbd>{formatShortcutKey(settings.keyboardShortcuts[action])}</kbd>
                      <button type="button" className="shortcut-change-button" onClick={() => {
                        setEditingShortcut(action);
                        setShortcutMessage("");
                      }}>
                        변경
                      </button>
                    </article>
                  ))}
                </div>
                {shortcutMessage ? <p className="shortcut-settings-message">{shortcutMessage}</p> : null}
                <div className="tool-actions">
                  <button type="button" onClick={resetKeyboardShortcuts}>기본값 복원</button>
                </div>
              </section>
            )}
          />

          <SettingsSection
            title="기록 관리"
            description="중복, 제거 복구, 태그, 스캔 로그"
            render={() => {
              const allTags = getAllTags(recordTags);

              return (
                <>
                  <section className="tool-card">
                    <strong>중복 의심</strong>
                    <p>파일명과 용량이 같은 기록을 묶었습니다.</p>
                    <div className="tool-result-list compact">
                      {duplicateGroups.slice(0, 8).map((group) => (
                        <button type="button" key={group.key} onClick={() => onOpenItem(group.items[0])}>
                          <b>{group.name}</b>
                          <span>{group.items.length}개 · {formatBytes(group.size)}</span>
                        </button>
                      ))}
                      {duplicateGroups.length === 0 ? <p>중복 의심 기록이 없습니다.</p> : null}
                    </div>
                  </section>

                  <section className="tool-card removed-records-card">
                    <strong>최근 제거한 기록</strong>
                    <p>앱에서만 삭제한 기록을 다시 LifeLine에 표시할 수 있습니다. 원본 파일은 건드리지 않습니다.</p>
                    <div className="tool-actions">
                      <button type="button" onClick={onRestoreAllRemovedRecords} disabled={removedRecords.length === 0}>
                        전체 복구
                      </button>
                    </div>
                    <div className="removed-record-list">
                      {removedRecords.slice(0, 12).map((batch) => {
                        const firstItem = batch.items[0];
                        const summary = summarizeRemovedBatch(batch);

                        return (
                          <article key={batch.id}>
                            <div>
                              <b>{firstItem ? getRecordTitle(firstItem) : "제거한 기록"}</b>
                              <span>{summary}</span>
                              <small>{formatDateTime(batch.removedAt)}</small>
                            </div>
                            <button type="button" onClick={() => onRestoreRemovedBatch(batch.id)}>
                              복구
                            </button>
                          </article>
                        );
                      })}
                      {removedRecords.length === 0 ? <p>최근 제거한 기록이 없습니다.</p> : null}
                    </div>
                  </section>

                  <section className="tool-card direct-import-card">
                    <strong>직접 추가한 기록</strong>
                    <p>지원 형식 화면에서 직접 넣은 파일 묶음입니다. 필요하면 LifeLine에서만 제거할 수 있습니다.</p>
                    <div className="direct-import-list">
                      {directImports.slice(0, 12).map((record) => (
                        <article key={record.id}>
                          <div>
                            <b>{record.title}</b>
                            <span>{record.itemCount.toLocaleString()}개 · {record.addedCount.toLocaleString()}개 추가 · {record.skippedCount.toLocaleString()}개 제외</span>
                            <small>{formatDateTime(record.addedAt)} · {summarizePath(record.sourcePaths[0] ?? "원본 경로 없음")}</small>
                          </div>
                          <button type="button" onClick={() => onRemoveDirectImport(record.id)}>
                            앱에서 제거
                          </button>
                        </article>
                      ))}
                      {directImports.length === 0 ? <p>직접 추가한 기록이 아직 없습니다.</p> : null}
                    </div>
                  </section>

                  <section className="tool-card">
                    <strong>태그</strong>
                    <p>날짜 상세의 문서 카드에서 태그를 추가할 수 있습니다.</p>
                    <div className="tool-chip-list">
                      {allTags.map((tag) => (
                        <button type="button" key={tag}>
                          #{tag}
                        </button>
                      ))}
                      {allTags.length === 0 ? <p>아직 태그가 없습니다.</p> : null}
                    </div>
                  </section>

                  <section className="tool-card tool-card-wide">
                    <strong>일기 파일명 패턴</strong>
                    <p>TXT/PDF/JSON은 아래 패턴과 맞을 때만 일기로 분류합니다. 애매한 파일은 미확인으로 보냅니다.</p>
                    <label>
                      패턴 목록
                      <textarea
                        value={diaryPatternText}
                        onChange={(event) => setDiaryPatternText(event.target.value)}
                        onBlur={applyDiaryPatterns}
                        rows={6}
                        placeholder={"diary\njournal\nhaema\n일기\nyyyy-mm\nyy-mm-dd"}
                      />
                    </label>
                    <div className="tool-actions">
                      <button type="button" onClick={applyDiaryPatterns}>패턴 저장</button>
                      <button
                        type="button"
                        onClick={() => {
                          setDiaryPatternText(DEFAULT_DIARY_PATTERNS.join("\n"));
                          onSettingsChange({ diaryPatterns: DEFAULT_DIARY_PATTERNS });
                        }}
                      >
                        기본값
                      </button>
                    </div>
                  </section>

                  <section className="tool-card tool-card-wide">
                    <strong>스캔 로그</strong>
                    <p>최근 스캔에서 인식/미확인/실패한 파일입니다. 현재 {items.length.toLocaleString()}개 기록, {scannedFolders.length.toLocaleString()}개 폴더가 적용 중입니다.</p>
                    <div className="tool-actions">
                      <button type="button" onClick={onClearScanLog}>로그 비우기</button>
                    </div>
                    <div className="scan-log-list">
                      {scanLog.slice(0, 40).map((entry, index) => (
                        <article key={`${entry.path}-${index}`} data-status={entry.status}>
                          <b>{entry.file_name}</b>
                          <span>{entry.status} · {entry.record_count}개 · {entry.date}</span>
                          <small>{entry.reason}</small>
                        </article>
                      ))}
                      {scanLog.length === 0 ? <p>아직 스캔 로그가 없습니다.</p> : null}
                    </div>
                  </section>
                </>
              );
            }}
          />

          <SettingsSection
            title="지원 형식 / 파일 직접 추가"
            description="형식별 파일 추가와 최신화 상태"
            defaultOpen={false}
            render={() => (
              <SupportedFormatsPanel
                settings={settings}
                items={items}
                directImports={directImports}
                selectedId={selectedSupportedFormatId}
                onSelect={setSelectedSupportedFormatId}
                onToggleHint={(id) => toggleFreshnessHint(settings, onSettingsChange, id)}
                onImportCalendarIcs={onImportCalendarIcs}
                onImportSupportedFiles={onImportSupportedFiles}
              />
            )}
          />
        </div>
      </section>
    </div>
  );
}

function SettingsSection({
  title,
  description,
  defaultOpen = false,
  render
}: {
  title: string;
  description: string;
  defaultOpen?: boolean;
  render: () => ReactNode;
}) {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [hasOpened, setHasOpened] = useState(defaultOpen);

  function handleToggle(event: SyntheticEvent<HTMLDetailsElement>) {
    const nextOpen = event.currentTarget.open;
    setIsOpen(nextOpen);
    if (nextOpen) {
      setHasOpened(true);
    }
  }

  return (
    <details className="settings-accordion-section" open={isOpen} onToggle={handleToggle}>
      <summary>
        <span>{title}</span>
        <small>{description}</small>
      </summary>
      {hasOpened ? <div className="settings-accordion-body">{render()}</div> : null}
    </details>
  );
}

function SupportedFormatsPanel({
  settings,
  items,
  directImports,
  selectedId,
  onSelect,
  onToggleHint,
  onImportCalendarIcs,
  onImportSupportedFiles
}: {
  settings: AppSettings;
  items: ArchiveItem[];
  directImports: DirectImportRecord[];
  selectedId: string;
  onSelect: (id: string) => void;
  onToggleHint: (id: string) => void;
  onImportCalendarIcs: () => void;
  onImportSupportedFiles: (format: SupportedFileFormat, mode?: "file" | "directory") => void;
}) {
  const importFreshness = useMemo(() => buildImportFreshness(items, directImports), [directImports, items]);
  const selectedEntry = importFreshness.find((entry) => entry.id === selectedId) ?? importFreshness[0] ?? null;
  const selectedFormat = getSupportedFormatById(selectedId);
  const selectedGuide = IMPORT_GUIDES[selectedId];
  const selectedTitle = selectedFormat?.title ?? selectedEntry?.label ?? "지원 형식";
  const selectedDescription =
    selectedFormat?.description
    ?? (selectedId === "calendar"
      ? ".ics 일정 백업 파일을 날짜별 일정 기록으로 추가합니다."
      : selectedId === "direct"
        ? "직접 추가한 파일 묶음의 최신화 상태를 확인합니다."
        : "가져온 기록의 상태를 확인합니다.");
  const selectedExtensionLabel =
    selectedFormat
      ? selectedFormat.extensions.map((extension) => extension.toUpperCase()).join(" · ")
      : selectedId === "calendar" ? "ICS" : selectedId === "direct" ? "DIRECT" : "UNKNOWN";

  return (
    <section className="tool-card tool-card-wide supported-format-browser">
      <div className="supported-format-browser-head">
        <div>
          <strong>지원 형식 / 파일 직접 추가</strong>
          <p>왼쪽에서 기록 형식을 고르면 오른쪽에서 추가 방법, 최신화 상태, 파일 추가 버튼을 한 번에 확인할 수 있습니다.</p>
        </div>
      </div>

      <div className="supported-format-browser-grid">
        <div className="supported-format-index" aria-label="지원 형식 목록">
          {importFreshness.map((entry) => {
            const importLabel = entry.lastImportedAt ? formatDateTime(entry.lastImportedAt) : "아직 추가 없음";

            return (
              <button
                type="button"
                key={entry.id}
                className={entry.id === selectedId ? "active" : ""}
                onClick={() => onSelect(entry.id)}
              >
                <span>{entry.label}</span>
                <small>{importLabel}</small>
              </button>
            );
          })}
        </div>

        <article className="supported-format-detail-card">
          <div>
            <b>{selectedTitle}</b>
            <small>{selectedDescription}</small>
            <span>{selectedExtensionLabel}</span>
          </div>

          <FormatFreshnessInfo
            entry={selectedEntry}
            mutedIds={settings.freshnessHintMutedIds}
            onToggleHint={onToggleHint}
          />

          <div className="supported-format-modal-actions">
            {selectedId === "calendar" ? (
              <button type="button" onClick={onImportCalendarIcs}>파일 추가</button>
            ) : null}
            {selectedFormat ? (
              <>
                <button type="button" onClick={() => onImportSupportedFiles(selectedFormat)}>파일 추가</button>
                {selectedFormat.allowDirectory && selectedFormat.id !== "kakaotalk-chat" ? (
                  <button type="button" onClick={() => onImportSupportedFiles(selectedFormat, "directory")}>폴더 추가</button>
                ) : null}
              </>
            ) : null}
          </div>

          {selectedGuide ? (
            <section className="supported-format-inline-guide">
              <strong>가져오는 법</strong>
              <ol>
                {selectedGuide.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
              <span>{selectedGuide.format}</span>
              {selectedGuide.note ? <small>{selectedGuide.note}</small> : null}
            </section>
          ) : (
            <section className="supported-format-inline-guide">
              <strong>가져오는 법</strong>
              <p>이 항목은 기록 상태 확인용입니다. 파일 추가가 필요한 형식은 왼쪽 목록에서 선택해 주세요.</p>
            </section>
          )}
        </article>
      </div>
    </section>
  );
}

function BookmarkCategorySettings({
  categories,
  events,
  onAdd,
  onUpdate,
  onRemove
}: {
  categories: BookmarkCategory[];
  events: LifeEvent[];
  onAdd: (name: string, color: string) => void;
  onUpdate: (id: string, updates: Pick<BookmarkCategory, "name" | "color">) => void;
  onRemove: (id: string) => void;
}) {
  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState("#7fb7d8");

  function submitCategory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedName = newName.trim();
    if (!trimmedName) return;

    onAdd(trimmedName, newColor);
    setNewName("");
  }

  return (
    <section className="tool-card tool-card-wide bookmark-category-card">
      <strong>중요한 날 유형</strong>
      <p>중요한 날을 만남, 여행, 기념일처럼 조용한 색으로 나눠둘 수 있습니다.</p>
      <div className="bookmark-category-list">
        {categories.map((category) => {
          const usedCount = events.filter((event) => normalizeBookmarkCategoryId(event.categoryId, categories) === category.id).length;

          return (
            <BookmarkCategoryRow
              category={category}
              key={category.id}
              usedCount={usedCount}
              onUpdate={onUpdate}
              onRemove={onRemove}
            />
          );
        })}
      </div>
      <form className="bookmark-category-add" onSubmit={submitCategory}>
        <input value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="새 유형 이름" />
        <input type="color" value={newColor} onChange={(event) => setNewColor(event.target.value)} aria-label="유형 색상" />
        <button type="submit">유형 추가</button>
      </form>
    </section>
  );
}

function BookmarkCategoryRow({
  category,
  usedCount,
  onUpdate,
  onRemove
}: {
  category: BookmarkCategory;
  usedCount: number;
  onUpdate: (id: string, updates: Pick<BookmarkCategory, "name" | "color">) => void;
  onRemove: (id: string) => void;
}) {
  const [name, setName] = useState(category.name);
  const [color, setColor] = useState(category.color);

  useEffect(() => {
    setName(category.name);
    setColor(category.color);
  }, [category.color, category.name]);

  return (
    <article className="bookmark-category-row" style={{ "--category-color": category.color } as CSSProperties}>
      <span className="bookmark-category-swatch" />
      <input value={name} onChange={(event) => setName(event.target.value)} disabled={category.isDefault} />
      <input type="color" value={color} onChange={(event) => setColor(event.target.value)} aria-label={`${category.name} 색상`} />
      <small>{usedCount.toLocaleString()}개</small>
      <button type="button" onClick={() => onUpdate(category.id, { name, color })}>
        저장
      </button>
      <button type="button" className="ghost-button" onClick={() => onRemove(category.id)} disabled={category.isDefault}>
        삭제
      </button>
    </article>
  );
}

function ImportGuideModal({ guide, onClose }: { guide: ImportGuide; onClose: () => void }) {
  return createPortal(
    <div className="import-guide-backdrop" onPointerDown={onClose}>
      <aside className="import-guide-modal" onPointerDown={(event) => event.stopPropagation()}>
        <div className="import-guide-head">
          <div>
            <p className="kicker">가져오는 법</p>
            <h3>{guide.title}</h3>
            <p>{guide.summary}</p>
          </div>
          <button type="button" onClick={onClose}>닫기</button>
        </div>
        <ol>
          {guide.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <div className="import-guide-meta">
          <span>{guide.format}</span>
          {guide.note ? <small>{guide.note}</small> : null}
        </div>
      </aside>
    </div>,
    document.body
  );
}

function FormatFreshnessInfo({
  entry,
  mutedIds = [],
  onToggleHint
}: {
  entry: ImportFreshnessItem | null;
  mutedIds?: string[];
  onToggleHint?: (id: string) => void;
}) {
  if (!entry) {
    return <em className="format-freshness-summary">최신화 정보 없음</em>;
  }

  if (entry.count === 0) {
    return <em className="format-freshness-summary">아직 기록 없음</em>;
  }

  const range = entry.oldest && entry.latest ? `${entry.oldest} ~ ${entry.latest}` : "날짜 미확인";
  const importLabel = entry.lastImportedAt ? formatDateTime(entry.lastImportedAt) : "-";
  const isHintMuted = mutedIds.includes(entry.id);
  const nextGuide = !isHintMuted ? getNextFreshnessGuide(entry) : "";

  return (
    <em className="format-freshness-summary">
      <span>최근 추가한 날짜: {importLabel}</span>
      <span>기록: {range}</span>
      <b>총 {entry.count.toLocaleString()}개</b>
      {nextGuide ? <small className="freshness-next-guide">{nextGuide}</small> : null}
      {entry.unknownCount > 0 ? <small>미확인 {entry.unknownCount.toLocaleString()}개 포함</small> : null}
      {onToggleHint ? (
        <button type="button" onClick={() => onToggleHint(entry.id)}>
          최신화 안내 {isHintMuted ? "켜기" : "끄기"}
        </button>
      ) : null}
    </em>
  );
}

function FormatFreshnessSummary({ entry }: { entry: ImportFreshnessItem | null }) {
  if (!entry) {
    return <em className="format-freshness-summary">최신화 정보 없음</em>;
  }

  if (entry.count === 0) {
    return <em className="format-freshness-summary">아직 추가된 기록이 없습니다.</em>;
  }

  const range = entry.oldest && entry.latest ? `${entry.oldest} ~ ${entry.latest}` : "날짜 미확인";
  const importLabel = entry.lastImportedAt ? formatDateTime(entry.lastImportedAt) : "기록 없음";

  return (
    <em className="format-freshness-summary">
      <b>{range}</b>
      <small>
        총 {entry.count.toLocaleString()}개 · 마지막 추가 {importLabel}
        {entry.unknownCount > 0 ? ` · 미확인 ${entry.unknownCount.toLocaleString()}개` : ""}
      </small>
    </em>
  );
}

function getNextFreshnessGuide(entry: ImportFreshnessItem) {
  if (!entry.latest || entry.latest === "unknown") return "";

  const nextDate = getNextDateText(entry.latest);
  if (!nextDate) return "";

  return `${entry.label}은 ${nextDate} 이후 파일을 추가하면 됩니다.`;
}

function getNextDateText(date: string) {
  const parsedDate = new Date(`${date}T00:00:00`);
  if (Number.isNaN(parsedDate.getTime())) return "";
  parsedDate.setDate(parsedDate.getDate() + 1);
  return toDateInputValue(parsedDate);
}

function toggleFreshnessHint(
  settings: AppSettings,
  onSettingsChange: (settings: Partial<AppSettings>) => void,
  id: string
) {
  const currentIds = new Set(settings.freshnessHintMutedIds);
  if (currentIds.has(id)) {
    currentIds.delete(id);
  } else {
    currentIds.add(id);
  }
  onSettingsChange({ freshnessHintMutedIds: [...currentIds] });
}

function BookmarkCategorySelect({
  categories,
  value,
  onChange
}: {
  categories: BookmarkCategory[];
  value: string;
  onChange: (categoryId: string) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const selectedCategory =
    categories.find((category) => category.id === value)
    ?? categories.find((category) => category.id === DEFAULT_BOOKMARK_CATEGORY_ID)
    ?? DEFAULT_BOOKMARK_CATEGORIES[DEFAULT_BOOKMARK_CATEGORIES.length - 1];

  return (
    <div
      className="bookmark-category-select"
      style={{ "--category-color": selectedCategory.color } as CSSProperties}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setIsOpen(false);
        }
      }}
    >
      <button type="button" className="bookmark-category-select-button" onClick={() => setIsOpen((current) => !current)}>
        <span className="bookmark-category-swatch" />
        <span>{selectedCategory.name}</span>
        <small>⌄</small>
      </button>
      {isOpen ? (
        <div className="bookmark-category-select-menu" role="listbox">
          {categories.map((category) => (
            <button
              type="button"
              key={category.id}
              className={category.id === selectedCategory.id ? "active" : ""}
              style={{ "--category-color": category.color } as CSSProperties}
              onClick={() => {
                onChange(category.id);
                setIsOpen(false);
              }}
            >
              <span className="bookmark-category-swatch" />
              <span>{category.name}</span>
            </button>
          ))}
          </div>
      ) : null}
    </div>
  );
}

function EventPanel({
  scope,
  categories,
  events,
  onAdd,
  onAddBookmarkCategory,
  onUpdateBookmarkCategory,
  onRemoveBookmarkCategory,
  onClose
}: {
  scope: LifeEventScope;
  categories: BookmarkCategory[];
  events: LifeEvent[];
  onAdd: (event: Omit<LifeEvent, "id" | "createdAt">) => void;
  onAddBookmarkCategory: (name: string, color: string) => void;
  onUpdateBookmarkCategory: (id: string, updates: Pick<BookmarkCategory, "name" | "color">) => void;
  onRemoveBookmarkCategory: (id: string) => void;
  onClose: () => void;
}) {
  const [date, setDate] = useState(toDateInputValue(new Date()));
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [categoryId, setCategoryId] = useState(DEFAULT_BOOKMARK_CATEGORY_ID);
  const [isCategorySettingsOpen, setIsCategorySettingsOpen] = useState(false);
  const [error, setError] = useState("");

  function submitEvent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedTitle = title.trim();

    if (!isFullDate(date)) {
      setError("날짜를 선택해 주세요.");
      return;
    }

    if (!trimmedTitle) {
      setError("중요한 날의 이름을 적어 주세요.");
      return;
    }

    onAdd({
      date,
      title: trimmedTitle,
      description: description.trim(),
      importance: scope === "major" ? 2 : 1,
      scope,
      categoryId: normalizeBookmarkCategoryId(categoryId, categories)
    });
  }

  const scopeTitle = scope === "major" ? "큰 북마크" : "작은 북마크";
  const scopeDescription =
    scope === "major"
      ? "연도 화면의 큰 북마크는 연도부터 월, 일 화면까지 이어져 보입니다."
      : "작은 북마크는 지금 보고 있는 월/일 흐름 안에서만 조용히 표시됩니다.";

  return (
    <div className="filter-backdrop" onPointerDown={onClose}>
      <section className="filter-panel event-panel" aria-label="중요한 날 추가" onPointerDown={(event) => event.stopPropagation()}>
        <div className="filter-panel-head">
          <div>
            <p className="kicker">BOOKMARK</p>
            <h2>중요한 날 추가</h2>
            <p>파일 기록이 없어도, 기억하고 싶은 날을 시간선에 남깁니다.</p>
            <small className="event-scope-note">{scopeTitle} · {scopeDescription}</small>
          </div>
          <div className="event-panel-head-actions">
            <button type="button" className="ghost-button" onClick={() => setIsCategorySettingsOpen((isOpen) => !isOpen)}>
              유형 설정
            </button>
            <button type="button" onClick={onClose}>
              닫기
            </button>
          </div>
        </div>

        <form className="event-panel-form" onSubmit={submitEvent}>
          <label className="filter-field">
            <span>날짜</span>
            <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
          </label>
          <label className="filter-field">
            <span>이름</span>
            <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="예: 성인된 날" />
          </label>
          <label className="filter-field event-note-field">
            <span>메모</span>
            <input value={description} onChange={(event) => setDescription(event.target.value)} placeholder="짧게 남기기" />
          </label>
          <label className="filter-field">
            <span>유형</span>
            <BookmarkCategorySelect categories={categories} value={categoryId} onChange={setCategoryId} />
          </label>
          {error ? <strong className="event-panel-error">{error}</strong> : null}
          <div className="filter-panel-foot">
            <span>{scopeDescription}</span>
            <div>
              <button type="button" className="ghost-button" onClick={onClose}>
                취소
              </button>
              <button type="submit">추가</button>
            </div>
          </div>
        </form>
        {isCategorySettingsOpen ? (
          <BookmarkCategorySettings
            categories={categories}
            events={events}
            onAdd={onAddBookmarkCategory}
            onUpdate={onUpdateBookmarkCategory}
            onRemove={onRemoveBookmarkCategory}
          />
        ) : null}
      </section>
    </div>
  );
}

function buildDayOverview(displayItems: ArchiveItem[], allDayItems: ArchiveItem[], events: LifeEvent[], hasLocationRecord: boolean) {
  const photoCount = displayItems.filter((item) => item.kind === "photo").length;
  const videoCount = displayItems.filter((item) => item.kind === "video").length;
  const diaryCount = displayItems.filter((item) => item.kind === "diary").length;
  const calendarCount = displayItems.filter((item) => item.kind === "calendar").length;
  const textCount = displayItems.filter((item) => item.kind === "text").length;
  const musicCount = displayItems.filter((item) => item.kind === "music").length;
  const otherCount = displayItems.filter((item) => item.kind === "other" || item.kind === "unknown").length;
  const kakaoItems = displayItems.filter((item) => item.kind === "chat" && isKakaoTalkRecord(item));
  const discordItems = displayItems.filter((item) => item.kind === "chat" && !isKakaoTalkRecord(item));
  const locationCount = allDayItems.filter((item) => item.kind === "location").length;
  const chips: DayOverviewChip[] = [];

  if (hasLocationRecord) {
    chips.push({
      id: "map",
      label: "이동 지도",
      countLabel: locationCount > 0 ? `${locationCount.toLocaleString()}개` : "있음",
      section: "map"
    });
  }
  if (events.length > 0) chips.push({ id: "events", label: "중요한 순간", countLabel: `${events.length.toLocaleString()}개`, section: "events" });
  if (diaryCount > 0) chips.push({ id: "diary", label: "일기", countLabel: `${diaryCount.toLocaleString()}개`, section: "diary", kind: "diary" });
  if (photoCount > 0) chips.push({ id: "photo", label: "사진", countLabel: `${photoCount.toLocaleString()}장`, section: "media", kind: "photo" });
  if (videoCount > 0) chips.push({ id: "video", label: "영상", countLabel: `${videoCount.toLocaleString()}개`, section: "media", kind: "video" });
  if (kakaoItems.length > 0) {
    chips.push({ id: "kakao", label: "카카오톡", countLabel: getChatOverviewCountLabel(kakaoItems), section: "records", kind: "chat" });
  }
  if (discordItems.length > 0) {
    chips.push({ id: "discord", label: "디스코드", countLabel: getChatOverviewCountLabel(discordItems), section: "records", kind: "chat" });
  }
  if (calendarCount > 0) chips.push({ id: "calendar", label: "일정", countLabel: `${calendarCount.toLocaleString()}개`, section: "records", kind: "calendar" });
  if (textCount > 0) chips.push({ id: "text", label: "텍스트", countLabel: `${textCount.toLocaleString()}개`, section: "records", kind: "text" });
  if (musicCount > 0) chips.push({ id: "music", label: "음악", countLabel: `${musicCount.toLocaleString()}개`, section: "records", kind: "music" });
  if (otherCount > 0) chips.push({ id: "other", label: "기타", countLabel: `${otherCount.toLocaleString()}개`, section: "records", kind: "all" });

  return {
    chips,
    summaryText: chips.length > 0 ? chips.map((chip) => `${chip.label} ${chip.countLabel}`).join(" · ") : "아직 크게 남아 있는 기록은 없습니다.",
    sentence: buildDayOverviewSentence({ photoCount, videoCount, diaryCount, chatCount: kakaoItems.length + discordItems.length, eventsCount: events.length, hasLocationRecord })
  };
}

function getChatOverviewCountLabel(items: ArchiveItem[]) {
  const messageCount = items.reduce((total, item) => total + Number(extractMessageCount(item.excerpt) ?? 0), 0);
  if (messageCount > 0) return `메시지 ${messageCount.toLocaleString()}개`;
  return `${items.length.toLocaleString()}개`;
}

function buildDayOverviewSentence({
  photoCount,
  videoCount,
  diaryCount,
  chatCount,
  eventsCount,
  hasLocationRecord
}: {
  photoCount: number;
  videoCount: number;
  diaryCount: number;
  chatCount: number;
  eventsCount: number;
  hasLocationRecord: boolean;
}) {
  if (photoCount >= 8) return "사진이 많이 남아 있는 날입니다.";
  if (hasLocationRecord && (photoCount > 0 || videoCount > 0)) return "이동 흔적과 장면이 함께 남아 있습니다.";
  if (diaryCount > 0 && chatCount > 0) return "생각과 대화가 함께 남아 있는 날입니다.";
  if (eventsCount > 0) return "기억해둘 만한 순간이 표시된 날입니다.";
  if (diaryCount > 0) return "그날의 생각이 글로 남아 있습니다.";
  if (chatCount > 0) return "대화의 흔적이 남아 있는 날입니다.";
  if (hasLocationRecord) return "이동 흔적이 조용히 남아 있습니다.";
  return "조용하지만 몇 개의 기록이 남아 있는 날입니다.";
}

function buildDayRecordNavCards(displayItems: ArchiveItem[]): DayRecordNavCard[] {
  const photoCount = displayItems.filter((item) => item.kind === "photo").length;
  const videoCount = displayItems.filter((item) => item.kind === "video").length;
  const diaryCount = displayItems.filter((item) => item.kind === "diary").length;
  const kakaoItems = displayItems.filter((item) => item.kind === "chat" && isKakaoTalkRecord(item));
  const discordItems = displayItems.filter((item) => item.kind === "chat" && !isKakaoTalkRecord(item));
  const calendarCount = displayItems.filter((item) => item.kind === "calendar").length;
  const musicCount = displayItems.filter((item) => item.kind === "music").length;
  const textCount = displayItems.filter((item) => item.kind === "text").length;
  const otherCount = displayItems.filter((item) => item.kind === "other" || item.kind === "unknown").length;
  const cards: DayRecordNavCard[] = [];

  if (photoCount + videoCount > 0) {
    cards.push({
      id: "media",
      label: "사진/영상",
      countLabel: [photoCount > 0 ? `사진 ${photoCount.toLocaleString()}장` : null, videoCount > 0 ? `영상 ${videoCount.toLocaleString()}개` : null]
        .filter(Boolean)
        .join(" · "),
      section: "media",
      kind: "all",
      iconId: photoCount > 0 ? "photo" : "video",
      priority: 1
    });
  }
  if (diaryCount > 0) {
    cards.push({ id: "diary", label: "일기", countLabel: `${diaryCount.toLocaleString()}개`, section: "diary", kind: "diary", iconId: "diary", priority: 2 });
  }
  if (kakaoItems.length > 0) {
    cards.push({ id: "kakao", label: "카카오톡", countLabel: getChatOverviewCountLabel(kakaoItems), section: "records", kind: "chat", iconId: "kakao", priority: 3 });
  }
  if (discordItems.length > 0) {
    cards.push({ id: "discord", label: "디스코드", countLabel: getChatOverviewCountLabel(discordItems), section: "records", kind: "chat", iconId: "discord", priority: 4 });
  }
  if (calendarCount > 0) {
    cards.push({ id: "calendar", label: "캘린더", countLabel: `일정 ${calendarCount.toLocaleString()}개`, section: "records", kind: "calendar", iconId: "calendar", priority: 5 });
  }
  if (musicCount > 0) {
    cards.push({ id: "music", label: "음악", countLabel: `${musicCount.toLocaleString()}곡`, section: "records", kind: "music", iconId: "music", priority: 6 });
  }
  if (textCount > 0) {
    cards.push({ id: "text", label: "PDF/TXT", countLabel: `문서 ${textCount.toLocaleString()}개`, section: "records", kind: "text", iconId: "text", priority: 7 });
  }
  if (otherCount > 0) {
    cards.push({ id: "other", label: "기타 기록", countLabel: `${otherCount.toLocaleString()}개`, section: "records", kind: "all", iconId: "other", priority: 9 });
  }

  return cards.sort((left, right) => left.priority - right.priority);
}

function DayDetail({
  point,
  allItems,
  events,
  eventCategories,
  recordTags,
  onBack,
  onMoveDay,
  onAddEvent,
  onUpdateEvent,
  onRemoveEvent,
  onAddTag,
  onRemoveTag,
  onRequestDelete,
  onDetailCardOpenChange,
  privacyModeEnabled
}: {
  point: TimelinePoint;
  allItems: ArchiveItem[];
  events: LifeEvent[];
  eventCategories: BookmarkCategory[];
  recordTags: RecordTagMap;
  onBack: () => void;
  onMoveDay: (offset: number) => void;
  onAddEvent: (event: Omit<LifeEvent, "id" | "createdAt">) => void;
  onUpdateEvent: (id: string, updates: Pick<LifeEvent, "title" | "description"> & { categoryId?: string }) => void;
  onRemoveEvent: (id: string) => void;
  onAddTag: (item: ArchiveItem, tag: string) => void;
  onRemoveTag: (item: ArchiveItem, tag: string) => void;
  onRequestDelete: (items: ArchiveItem[]) => void;
  onDetailCardOpenChange: (isOpen: boolean) => void;
  privacyModeEnabled: boolean;
}) {
  const displayItems = useMemo(
    () => point.items.filter((item) => item.kind !== "location" && !(privacyModeEnabled && isYouTubeHistoryRecord(item))),
    [point.items, privacyModeEnabled]
  );
  const summary = privacyModeEnabled ? getKindSummary(displayItems) : getKindSummary(point.items);
  const displaySummary = useMemo(() => getKindSummary(displayItems), [displayItems]);
  const [activeKind, setActiveKind] = useState<ArchiveKind | "all">("all");
  const [isEventFormOpen, setIsEventFormOpen] = useState(false);
  const [eventTitle, setEventTitle] = useState("");
  const [eventDescription, setEventDescription] = useState("");
  const [eventCategoryId, setEventCategoryId] = useState(DEFAULT_BOOKMARK_CATEGORY_ID);
  const [activeDetailCard, setActiveDetailCard] = useState<DayOverviewChip | null>(null);
  const [dayDetailQuery, setDayDetailQuery] = useState("");
  const [dayDetailContentHits, setDayDetailContentHits] = useState<ArchiveSearchHit[]>([]);
  const [isSelectionMode, setIsSelectionMode] = useState(false);
  const [selectedSourcePaths, setSelectedSourcePaths] = useState<string[]>([]);
  const [lastSelectedSourcePath, setLastSelectedSourcePath] = useState<string | null>(null);
  const [chatView, setChatView] = useState<{
    item: ArchiveItem;
    messages: ChatMessage[];
    isLoading: boolean;
    error: string | null;
  } | null>(null);
  const [diaryView, setDiaryView] = useState<{
    item: ArchiveItem;
    content: string | null;
    page: number | null;
    isLoading: boolean;
    error: string | null;
  } | null>(null);
  const [mapView, setMapView] = useState<{
    data: DayLocationMapData | null;
    isLoading: boolean;
    error: string | null;
  } | null>(null);
  const [inlineDiaryEntries, setInlineDiaryEntries] = useState<InlineDiaryEntry[]>([]);
  const [highlightedSection, setHighlightedSection] = useState<DayOverviewSection | null>(null);
  const mapSectionRef = useRef<HTMLDivElement>(null);
  const eventsSectionRef = useRef<HTMLElement>(null);
  const diarySectionRef = useRef<HTMLDivElement>(null);
  const recordsSectionRef = useRef<HTMLDivElement>(null);
  const mediaSectionRef = useRef<HTMLDivElement>(null);
  const selectedDetailHeadRef = useRef<HTMLDivElement>(null);

  const filteredItems = useMemo(() => {
    if (activeDetailCard?.id === "media") return displayItems.filter((item) => item.kind === "photo" || item.kind === "video");

    const kindFilteredItems = activeKind === "all" ? displayItems : displayItems.filter((item) => item.kind === activeKind);
    if (activeDetailCard?.id === "kakao") return kindFilteredItems.filter((item) => item.kind === "chat" && isKakaoTalkRecord(item));
    if (activeDetailCard?.id === "discord") return kindFilteredItems.filter((item) => item.kind === "chat" && !isKakaoTalkRecord(item));

    return kindFilteredItems;
  }, [activeDetailCard?.id, activeKind, displayItems]);
  const normalizedDayDetailQuery = dayDetailQuery.trim().toLocaleLowerCase();
  const dayDetailSearchHits = useMemo(
    () => (normalizedDayDetailQuery.length >= 2 ? searchIndexedArchiveItems(dayDetailQuery, filteredItems) : []),
    [dayDetailQuery, filteredItems, normalizedDayDetailQuery.length]
  );
  useEffect(() => {
    if (normalizedDayDetailQuery.length < 2) {
      setDayDetailContentHits([]);
      return;
    }

    const searchableContentItems = filteredItems.filter((item) => item.kind === "chat" || item.kind === "diary");
    if (searchableContentItems.length === 0) {
      setDayDetailContentHits([]);
      return;
    }

    let isAlive = true;
    const query = dayDetailQuery.trim();
    const normalizedQuery = normalizedDayDetailQuery;

    async function searchDayDetailContent() {
      const hits: ArchiveSearchHit[] = [];

      for (const item of searchableContentItems) {
        try {
          if (item.kind === "chat") {
            const messages = await invoke<ChatMessage[]>("get_chat_day_messages", {
              path: item.source_path,
              date: item.date
            });
            const matchedMessage = messages.find((message) =>
              `${message.author} ${message.time} ${message.content}`.toLocaleLowerCase().includes(normalizedQuery)
            );

            if (matchedMessage) {
              hits.push({
                item_path: item.path,
                source_path: item.source_path,
                matched_in: "채팅 내용",
                snippet: makeSearchSnippet(`${matchedMessage.author} ${matchedMessage.time} ${matchedMessage.content}`.trim(), normalizedQuery)
              });
            }
          } else if (item.kind === "diary") {
            const diaryContent = await invoke<DiaryDayContent>("get_diary_day_content", {
              path: item.source_path,
              date: item.date,
              pageHint: item.page ?? getDayNumber(item.date)
            });
            const content = diaryContent.content?.trim() ?? "";

            if (content.toLocaleLowerCase().includes(normalizedQuery)) {
              hits.push({
                item_path: item.path,
                source_path: item.source_path,
                matched_in: "일기 내용",
                snippet: makeSearchSnippet(content, normalizedQuery)
              });
            }
          }
        } catch {
          // 일 상세 검색은 보조 탐색이므로, 개별 원문을 못 읽어도 목록 표시를 막지 않습니다.
        }
      }

      if (!isAlive || dayDetailQuery.trim() !== query) return;
      setDayDetailContentHits(hits);
    }

    setDayDetailContentHits([]);
    searchDayDetailContent();

    return () => {
      isAlive = false;
    };
  }, [dayDetailQuery, filteredItems, normalizedDayDetailQuery]);
  const combinedDayDetailSearchHits = useMemo(
    () => [...dayDetailSearchHits, ...dayDetailContentHits],
    [dayDetailContentHits, dayDetailSearchHits]
  );
  const dayDetailSearchPathSet = useMemo(
    () => new Set(combinedDayDetailSearchHits.flatMap((hit) => [hit.item_path, hit.source_path])),
    [combinedDayDetailSearchHits]
  );
  const searchedFilteredItems = useMemo(
    () =>
      normalizedDayDetailQuery.length >= 2
        ? filteredItems.filter((item) => dayDetailSearchPathSet.has(item.path) || dayDetailSearchPathSet.has(item.source_path))
        : filteredItems,
    [dayDetailSearchPathSet, filteredItems, normalizedDayDetailQuery.length]
  );

  const diaryItems = useMemo(
    () => displayItems.filter((item) => item.kind === "diary"),
    [displayItems]
  );
  const locationSourceItems = useMemo(
    () => getUniqueSourceItems(allItems.filter((item) => item.kind === "location")),
    [allItems]
  );
  const mapRequestItems = useMemo(
    () => mergeMapRequestItems(point.items, locationSourceItems),
    [locationSourceItems, point.items]
  );
  const hasLocationRecordForDate = useMemo(
    () => allItems.some((item) => item.kind === "location" && item.date === point.id),
    [allItems, point.id]
  );

  const galleryDocumentItems = useMemo(
    () => searchedFilteredItems.filter((item) => item.kind !== "photo" && item.kind !== "video" && item.kind !== "diary"),
    [searchedFilteredItems]
  );

  const galleryMediaItems = useMemo(
    () => searchedFilteredItems.filter((item) => item.kind === "photo" || item.kind === "video"),
    [searchedFilteredItems]
  );
  const canOpenLocationMap = useMemo(
    () =>
      !privacyModeEnabled &&
      !point.isUnknown &&
      isFullDate(point.id) &&
      (hasLocationRecordForDate || point.items.some((item) => item.kind === "photo")),
    [hasLocationRecordForDate, point.id, point.isUnknown, point.items, privacyModeEnabled]
  );
  const dayOverview = useMemo(
    () => buildDayOverview(displayItems, privacyModeEnabled ? displayItems : point.items, events, privacyModeEnabled ? false : hasLocationRecordForDate),
    [displayItems, events, hasLocationRecordForDate, point.items, privacyModeEnabled]
  );
  const dayRecordNavCards = useMemo(() => buildDayRecordNavCards(displayItems), [displayItems]);
  const visibleEvents = useMemo(
    () =>
      normalizedDayDetailQuery.length >= 2
        ? events.filter((event) => `${event.title} ${event.description ?? ""} ${event.date}`.toLocaleLowerCase().includes(normalizedDayDetailQuery))
        : events,
    [events, normalizedDayDetailQuery]
  );
  const overviewMediaItems = useMemo(
    () => displayItems.filter((item) => item.kind === "photo" || item.kind === "video").slice(0, 8),
    [displayItems]
  );
  const visibleInlineDiaryEntries = useMemo(
    () =>
      normalizedDayDetailQuery.length >= 2
        ? inlineDiaryEntries.filter((entry) => {
            const indexedText = getIndexedSearchFields(entry.item).map((field) => field.value).join(" ");
            return `${indexedText} ${entry.content ?? ""}`.toLocaleLowerCase().includes(normalizedDayDetailQuery);
          })
        : inlineDiaryEntries,
    [inlineDiaryEntries, normalizedDayDetailQuery]
  );
  const shouldShowEmptyList = searchedFilteredItems.length === 0 && !(activeKind === "all" && hasLocationRecordForDate);
  const isDiaryDetailOpen = activeDetailCard?.section === "diary";
  const isEventsDetailOpen = activeDetailCard?.section === "events";
  const isRecordsDetailOpen = activeDetailCard?.section === "records";
  const isMediaDetailOpen = activeDetailCard?.section === "media";
  const isListDetailOpen = isRecordsDetailOpen || isMediaDetailOpen;
  const isAnyDayDetailPanelOpen = Boolean(activeDetailCard || chatView || diaryView || mapView);

  useEffect(() => {
    onDetailCardOpenChange(isAnyDayDetailPanelOpen);
    return () => onDetailCardOpenChange(false);
  }, [isAnyDayDetailPanelOpen, onDetailCardOpenChange]);

  const tabs = useMemo(() => {
    return [
      { id: "all" as const, label: "전체", count: displayItems.length },
      ...displaySummary.map(({ kind, count }) => ({
        id: kind,
        label: KIND_LABEL[kind],
        count
      }))
    ];
  }, [displayItems.length, displaySummary]);
  const selectedItems = useMemo(
    () => getUniqueSourceItems(displayItems.filter((item) => selectedSourcePaths.includes(item.source_path))),
    [displayItems, selectedSourcePaths]
  );
  const filteredSelectionItems = useMemo(() => getUniqueSourceItems(searchedFilteredItems), [searchedFilteredItems]);

  useEffect(() => {
    const availableSourcePaths = new Set(displayItems.map((item) => item.source_path));
    setSelectedSourcePaths((currentPaths) => currentPaths.filter((path) => availableSourcePaths.has(path)));
    setLastSelectedSourcePath((currentPath) => (currentPath && availableSourcePaths.has(currentPath) ? currentPath : null));
  }, [displayItems]);

  useEffect(() => {
    if (!isEventFormOpen) return;

    function closeOnEscape(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") {
        setIsEventFormOpen(false);
      }
    }

    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [isEventFormOpen]);

  function toggleSelectedItem(item: ArchiveItem) {
    setSelectedSourcePaths((currentPaths) =>
      currentPaths.includes(item.source_path)
        ? currentPaths.filter((path) => path !== item.source_path)
        : [...currentPaths, item.source_path]
    );
    setLastSelectedSourcePath(item.source_path);
  }

  function selectSourcePaths(sourcePaths: string[]) {
    setSelectedSourcePaths((currentPaths) => [...new Set([...currentPaths, ...sourcePaths])]);
  }

  function selectFilteredItems() {
    const paths = getUniqueSourcePaths(filteredSelectionItems);
    setSelectedSourcePaths(paths);
    setLastSelectedSourcePath(paths[paths.length - 1] ?? null);
    setIsSelectionMode(true);
  }

  function selectAllDayItems() {
    const paths = getUniqueSourcePaths(displayItems);
    setSelectedSourcePaths(paths);
    setLastSelectedSourcePath(paths[paths.length - 1] ?? null);
    setIsSelectionMode(true);
  }

  function clearSelectedItems() {
    setSelectedSourcePaths([]);
    setLastSelectedSourcePath(null);
  }

  function getDaySectionElement(section: DayOverviewSection) {
    if (section === "map") return mapSectionRef.current;
    if (section === "events") return eventsSectionRef.current;
    if (section === "diary") return diarySectionRef.current;
    if (section === "media") return mediaSectionRef.current;
    return recordsSectionRef.current;
  }

  function scrollToDaySection(chip: DayOverviewChip) {
    if (chip.section === "map") {
      onDetailCardOpenChange(true);
      openLocationMap();
      return;
    }

    setDayDetailQuery("");
    setActiveDetailCard((currentCard) => {
      const nextCard = currentCard?.id === chip.id ? null : chip;
      onDetailCardOpenChange(Boolean(nextCard));
      return nextCard;
    });
    if (chip.kind) setActiveKind(chip.kind);

    window.setTimeout(() => {
      const target = selectedDetailHeadRef.current ?? getDaySectionElement(chip.section);
      target?.scrollIntoView({ behavior: "smooth", block: "start" });
      setHighlightedSection(chip.section);
      window.setTimeout(() => setHighlightedSection(null), 900);
    }, 40);
  }

  function handleItemSelectionGesture(item: ArchiveItem, event: MouseEvent<HTMLElement>) {
    if (!isSelectionMode && !event.ctrlKey && !event.metaKey && !event.shiftKey) return false;

    event.preventDefault();
    event.stopPropagation();

    if (event.shiftKey && lastSelectedSourcePath) {
      const startIndex = filteredSelectionItems.findIndex((candidate) => candidate.source_path === lastSelectedSourcePath);
      const endIndex = filteredSelectionItems.findIndex((candidate) => candidate.source_path === item.source_path);

      if (startIndex >= 0 && endIndex >= 0) {
        const [fromIndex, toIndex] = startIndex <= endIndex ? [startIndex, endIndex] : [endIndex, startIndex];
        selectSourcePaths(getUniqueSourcePaths(filteredSelectionItems.slice(fromIndex, toIndex + 1)));
        setLastSelectedSourcePath(item.source_path);
        return true;
      }
    }

    toggleSelectedItem(item);
    if (!isSelectionMode) setIsSelectionMode(true);
    return true;
  }

  useEffect(() => {
    let isAlive = true;

    if (diaryItems.length === 0) {
      setInlineDiaryEntries([]);
      return;
    }

    setInlineDiaryEntries(
      diaryItems.map((item) => ({
        item,
        content: null,
        page: null,
        isLoading: true,
        error: null
      }))
    );

    diaryItems.forEach((item) => {
      invoke<DiaryDayContent>("get_diary_day_content", {
        path: item.source_path,
        date: item.date,
        pageHint: item.page ?? getDayNumber(item.date)
      })
        .then((diaryContent) => {
          if (!isAlive) return;
          setInlineDiaryEntries((entries) =>
            entries.map((entry) =>
              entry.item.path === item.path
                ? {
                    ...entry,
                    content: diaryContent.content?.trim() || null,
                    page: diaryContent.page,
                    isLoading: false,
                    error: null
                  }
                : entry
            )
          );
        })
        .catch((error) => {
          if (!isAlive) return;
          setInlineDiaryEntries((entries) =>
            entries.map((entry) =>
              entry.item.path === item.path
                ? {
                    ...entry,
                    content: null,
                    page: null,
                    isLoading: false,
                    error: error instanceof Error ? error.message : String(error)
                  }
                : entry
            )
          );
        });
    });

    return () => {
      isAlive = false;
    };
  }, [diaryItems]);

  async function viewChat(item: ArchiveItem) {
    onDetailCardOpenChange(true);
    setChatView({ item, messages: [], isLoading: true, error: null });

    try {
      const messages = await invoke<ChatMessage[]>("get_chat_day_messages", {
        path: item.source_path,
        date: item.date
      });

      setChatView({ item, messages, isLoading: false, error: null });
    } catch (error) {
      setChatView({
        item,
        messages: [],
        isLoading: false,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  async function viewDiary(item: ArchiveItem) {
    onDetailCardOpenChange(true);
    setDiaryView({ item, content: null, page: null, isLoading: true, error: null });

    try {
      const diaryContent = await invoke<DiaryDayContent>("get_diary_day_content", {
        path: item.source_path,
        date: item.date,
        pageHint: item.page ?? getDayNumber(item.date)
      });

      setDiaryView({
        item,
        content: diaryContent.content,
        page: diaryContent.page,
        isLoading: false,
        error: null
      });
    } catch (error) {
      setDiaryView({
        item,
        content: null,
        page: null,
        isLoading: false,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  async function openLocationMap() {
    if (!isFullDate(point.id)) return;

    onDetailCardOpenChange(true);
    setMapView({ data: null, isLoading: true, error: null });

    try {
      const data = await invoke<DayLocationMapData>("get_day_location_map", {
        date: point.id,
        items: mapRequestItems
      });

      setMapView({ data, isLoading: false, error: null });
    } catch (error) {
      setMapView({
        data: null,
        isLoading: false,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  function submitLifeEvent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = eventTitle.trim();

    if (!title || point.isUnknown || !isFullDate(point.id)) return;

    onAddEvent({
      date: point.id,
      title,
      description: eventDescription.trim(),
      importance: 1,
      scope: "minor",
      categoryId: normalizeBookmarkCategoryId(eventCategoryId, eventCategories)
    });
    setEventTitle("");
    setEventDescription("");
    setEventCategoryId(DEFAULT_BOOKMARK_CATEGORY_ID);
    setIsEventFormOpen(false);
  }

  return (
    <>
      <div className="day-detail-stepper" aria-label="day navigation">
        <button type="button" onClick={() => onMoveDay(-1)} aria-label="previous day">
          &larr;
        </button>
        <button type="button" onClick={() => onMoveDay(1)} aria-label="next day">
          &rarr;
        </button>
      </div>
      <button type="button" className="day-detail-back-floating ui-icon-button" onClick={onBack} aria-label="뒤로" title="뒤로">
        <ButtonIcon src={BUTTON_ICON_PATHS.back} label="뒤로" />
      </button>

      <section className="day-detail">
      <div className="day-detail-header">
        <div>
          <p className="kicker">하루의 흔적</p>
          <h2>{getPointHeading(point)}</h2>
          <p>{getPointDescription(point)}</p>
        </div>
        <div className="kind-summary detail-summary-chips">
          {summary.map(({ kind, count }) => (
            <span key={kind}>
              {KIND_LABEL[kind]} {count}
            </span>
          ))}
        </div>
      </div>

      <section className="day-overview-card">
        <div className="day-overview-topline">
          <div className="day-overview-copy">
          <span>남아 있는 기록</span>
          <strong>{dayOverview.sentence}</strong>
        </div>
          {!point.isUnknown && isFullDate(point.id) ? (
            <button
              type="button"
              className="day-event-quick-add"
              onClick={() => {
                setActiveDetailCard(null);
                setSelectedSourcePaths([]);
                setLastSelectedSourcePath(null);
                setIsSelectionMode(false);
                setIsEventFormOpen(true);
              }}
            >
              + 중요한 순간
            </button>
          ) : null}
        </div>
        {overviewMediaItems.length > 0 ? (
          <div className="day-media-preview">
            <div>
              <span>사진/영상 미리보기</span>
              {galleryMediaItems.length > overviewMediaItems.length ? (
                <button type="button" onClick={() => scrollToDaySection({ id: "media-more", label: "사진/영상", countLabel: "", section: "media", kind: "all" })}>
                  더 보기
                </button>
              ) : null}
            </div>
            <div className="day-media-preview-strip">
              {overviewMediaItems.map((item) => (
                <button type="button" key={`preview-${item.path}`} onClick={() => openOriginal(item)} aria-label={getRecordTitle(item)}>
                  {item.kind === "photo" ? (
                    <PhotoDataPreview item={item} className="day-media-preview-thumb" showPlaceholderLabel={false} />
                  ) : (
                    <span className="day-video-preview-thumb">
                      <i>▶</i>
                      <b>{summarizeMediaName(item.name)}</b>
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <div className="day-primary-card-grid" aria-label="주요 기록 바로가기">
          <button
            type="button"
            className="day-feature-card"
            data-active={activeDetailCard?.id === "diary-card" ? "true" : "false"}
            disabled={diaryItems.length === 0}
            onClick={() => scrollToDaySection({ id: "diary-card", label: "일기", countLabel: `${diaryItems.length.toLocaleString()}개`, section: "diary", kind: "diary" })}
          >
            <span>일기</span>
            <strong>{diaryItems.length > 0 ? "그날의 글 보기" : "남은 일기 없음"}</strong>
            <small>{diaryItems.length > 0 ? `${diaryItems.length.toLocaleString()}개의 일기가 있습니다.` : "이 날에는 일기가 없습니다."}</small>
          </button>
          <button
            type="button"
            className="day-feature-card"
            data-state={canOpenLocationMap ? "available" : "empty"}
            disabled={!canOpenLocationMap}
            onClick={() => scrollToDaySection({ id: "map-card", label: "지도", countLabel: "", section: "map" })}
            title={privacyModeEnabled ? "개인정보 모드에서는 위치 지도를 숨깁니다." : canOpenLocationMap ? "이 날의 이동 지도 보기" : "이 날에는 위치 기록이나 GPS 사진이 없습니다."}
          >
            <span>지도</span>
            <strong>{privacyModeEnabled ? "개인정보 모드" : canOpenLocationMap ? "이동 흔적 보기" : "위치 기록 없음"}</strong>
            <small>{privacyModeEnabled ? "위치 지도는 숨겨져 있습니다." : canOpenLocationMap ? "동선과 GPS 사진을 한곳에서 봅니다." : "Google Timeline 또는 GPS 사진이 있는 날에 열립니다."}</small>
          </button>
        </div>
        {dayOverview.chips.length > 0 ? (
          <div className="day-overview-chips" aria-label="이 날의 기록 바로가기">
            {dayOverview.chips.map((chip) => (
              <button type="button" key={chip.id} data-section={chip.section} onClick={() => scrollToDaySection(chip)}>
                <span>{chip.label}</span>
                <b>{chip.countLabel}</b>
              </button>
            ))}
          </div>
        ) : null}
        <div className="day-feature-card-grid" aria-label="하루 주요 기능">
          <button
            type="button"
            className="day-feature-card"
            data-state={canOpenLocationMap ? "available" : "empty"}
            disabled={!canOpenLocationMap}
            onClick={() => scrollToDaySection({ id: "map-card", label: "지도", countLabel: "", section: "map" })}
            title={privacyModeEnabled ? "개인정보 모드에서는 위치 지도를 숨깁니다." : canOpenLocationMap ? "이 날의 이동 지도 보기" : "이 날에는 위치 기록이나 GPS 사진이 없습니다."}
          >
            <span>지도</span>
            <strong>{privacyModeEnabled ? "개인정보 모드" : canOpenLocationMap ? "이동 흔적 보기" : "위치 기록 없음"}</strong>
            <small>{privacyModeEnabled ? "위치 지도는 숨겨져 있습니다." : canOpenLocationMap ? "동선과 GPS 사진을 한곳에서 봅니다." : "Google Timeline 또는 GPS 사진이 있는 날에 열립니다."}</small>
          </button>
        </div>
        {dayRecordNavCards.length > 0 || events.length > 0 ? (
          <div className="day-record-nav-grid" aria-label="기록 종류 바로가기">
            {events.length > 0 ? (
              <button
                type="button"
                key="events"
                className="day-record-nav-card"
                data-active={activeDetailCard?.id === "events" ? "true" : "false"}
                onClick={() =>
                  scrollToDaySection({
                    id: "events",
                    label: "중요한 순간",
                    countLabel: `${events.length.toLocaleString()}개`,
                    section: "events"
                  })
                }
              >
                <span className="record-type-icon" data-icon="other" aria-hidden="true">
                  ✦
                </span>
                <span>중요한 순간</span>
                <b>{events.length.toLocaleString()}개</b>
              </button>
            ) : null}
            {dayRecordNavCards.map((card) => {
              if (card.id === "diary") return null;
              const icon = RECORD_ICON_REGISTRY[card.iconId];

              return (
                <button
                  type="button"
                  key={card.id}
                  className="day-record-nav-card"
                  data-active={activeDetailCard?.id === card.id ? "true" : "false"}
                  onClick={() => scrollToDaySection(card)}
                >
                  <span className="record-type-icon" data-icon={card.iconId} aria-hidden="true">
                    {icon.assetPath ? <img src={icon.assetPath} alt="" /> : icon.glyph}
                  </span>
                  <span>{card.label}</span>
                  <b>{card.countLabel}</b>
                </button>
              );
            })}
          </div>
        ) : null}
      </section>

      {activeDetailCard && !isEventFormOpen ? (
        <>
          <div className="day-selected-detail-head" key={activeDetailCard.id} ref={selectedDetailHeadRef} data-section={activeDetailCard.section}>
          <div className="day-selected-detail-title">
            <span>열어둔 기록</span>
            <strong>{activeDetailCard.label}</strong>
            <small>{activeDetailCard.countLabel}</small>
          </div>
          <label className="day-detail-search">
            <span>이 날짜에서 검색</span>
            <input
              value={dayDetailQuery}
              onChange={(event) => setDayDetailQuery(event.target.value)}
              placeholder="현재 기록 안에서 찾기"
            />
          </label>
          <button
            type="button"
            onClick={() => {
              setActiveDetailCard(null);
              setDayDetailQuery("");
              onDetailCardOpenChange(false);
            }}
          >
            닫기
          </button>
          </div>
          <label className="day-detail-search day-detail-search-sticky">
            <span>이 날짜에서 검색</span>
            <input
              value={dayDetailQuery}
              onChange={(event) => setDayDetailQuery(event.target.value)}
              placeholder="현재 기록 안에서 찾기"
            />
          </label>
        </>
      ) : null}

      {false && canOpenLocationMap ? (
        <div
          className="location-map-entry"
          ref={mapSectionRef}
          data-highlighted={highlightedSection === "map" ? "true" : "false"}
        >
          <div>
            <strong>이 날의 이동 지도</strong>
            <p>Google Timeline 좌표와 사진 GPS가 있으면 같은 지도 위에 겹쳐 보여줍니다.</p>
          </div>
          <button type="button" onClick={openLocationMap}>
            지도 보기
          </button>
        </div>
      ) : null}

      {isEventsDetailOpen && !point.isUnknown && isFullDate(point.id) ? (
        <section
          className="life-event-panel"
          ref={eventsSectionRef}
          data-highlighted={highlightedSection === "events" ? "true" : "false"}
        >
          <div>
            <strong>중요한 순간</strong>
            <p>이 날을 북마크하면 월/일 시간선에 조용한 가지처럼 표시됩니다.</p>
          </div>
          {visibleEvents.length > 0 ? (
            <div className="life-event-list">
              {visibleEvents.map((event) => (
                <LifeEventListItem
                  event={event}
                  category={getBookmarkCategory(event, eventCategories)}
                  categories={eventCategories}
                  key={event.id}
                  onUpdate={onUpdateEvent}
                  onRemove={onRemoveEvent}
                />
              ))}
            </div>
          ) : <p className="day-detail-empty-result">이 날짜에서 찾은 중요한 순간이 없습니다.</p>}
        </section>
      ) : null}

      {isEventFormOpen && !point.isUnknown && isFullDate(point.id) ? (
        <div className="day-event-modal-backdrop" onPointerDown={() => setIsEventFormOpen(false)}>
          <form className="day-event-modal" onSubmit={submitLifeEvent} onPointerDown={(event) => event.stopPropagation()}>
            <div className="day-event-modal-head">
              <div>
                <p className="kicker">BOOKMARK</p>
                <strong>이 날의 중요한 순간</strong>
                <span>{point.id}</span>
              </div>
              <button type="button" onClick={() => setIsEventFormOpen(false)} aria-label="닫기">
                ×
              </button>
            </div>
            <label>
              제목
              <input
                autoFocus
                value={eventTitle}
                onChange={(inputEvent) => setEventTitle(inputEvent.target.value)}
                placeholder="예: 하은이 만난 날"
              />
            </label>
            <label>
              메모
              <input
                value={eventDescription}
                onChange={(inputEvent) => setEventDescription(inputEvent.target.value)}
                placeholder="짧게 남겨둘 말"
              />
            </label>
            <label>
              유형
              <BookmarkCategorySelect categories={eventCategories} value={eventCategoryId} onChange={setEventCategoryId} />
            </label>
            <div className="day-event-modal-actions">
              <button type="button" className="ghost-button" onClick={() => setIsEventFormOpen(false)}>
                취소
              </button>
              <button type="submit">추가</button>
            </div>
          </form>
        </div>
      ) : null}

      {isDiaryDetailOpen && (activeKind === "all" || activeKind === "diary") && inlineDiaryEntries.length > 0 ? (
        <div ref={diarySectionRef} data-highlighted={highlightedSection === "diary" ? "true" : "false"}>
          <DayDiarySection
            entries={visibleInlineDiaryEntries}
            selectedSourcePaths={selectedSourcePaths}
            onToggleSelect={toggleSelectedItem}
            onRequestDelete={(item) => onRequestDelete([item])}
          />
        </div>
      ) : null}

      {isListDetailOpen && !isEventFormOpen ? (
      <div className="day-toolbar">
        <div className="day-kind-tabs" role="tablist" aria-label="기록 종류">
          {tabs.map((tab) => (
            <button
              type="button"
              className={activeKind === tab.id ? "active" : ""}
              key={tab.id}
              onClick={() => setActiveKind(tab.id)}
            >
              {tab.label}
              <span>{tab.count}</span>
            </button>
          ))}
        </div>
        <div className="file-control-bar">
          <span>
            {selectedItems.length > 0
              ? `${selectedItems.length.toLocaleString()}개 선택됨`
              : isSelectionMode
                ? "사진을 클릭해서 여러 개 선택할 수 있습니다."
                : "선택 모드를 켜면 여러 기록을 한 번에 지울 수 있습니다."}
          </span>
          <button type="button" onClick={() => setIsSelectionMode((currentValue) => !currentValue)}>
            {isSelectionMode ? "선택 모드 끄기" : "선택 모드"}
          </button>
          <button type="button" onClick={clearSelectedItems} disabled={selectedItems.length === 0}>
            선택 해제
          </button>
          <button type="button" onClick={selectFilteredItems} disabled={filteredSelectionItems.length === 0}>
            현재 보기 전체 선택
          </button>
          <button type="button" onClick={selectAllDayItems} disabled={displayItems.length === 0}>
            이 날 전체 선택
          </button>
          <button type="button" className="danger-button" onClick={() => onRequestDelete(selectedItems)} disabled={selectedItems.length === 0}>
            앱에서만 삭제
          </button>
        </div>
      </div>
      ) : null}

      {isListDetailOpen && !isEventFormOpen && (isSelectionMode || selectedItems.length > 0) ? (
        <div className="selection-dock" role="status" aria-live="polite">
          <strong>{selectedItems.length.toLocaleString()}개 선택됨</strong>
          <span>{isSelectionMode ? "그냥 클릭하면 선택, Shift 클릭하면 구간 선택" : "Ctrl/Shift 클릭으로 선택 가능"}</span>
          <button type="button" onClick={selectFilteredItems} disabled={filteredSelectionItems.length === 0}>
            현재 보기 전체
          </button>
          <button type="button" onClick={clearSelectedItems} disabled={selectedItems.length === 0}>
            해제
          </button>
          <button type="button" className="danger-button" onClick={() => onRequestDelete(selectedItems)} disabled={selectedItems.length === 0}>
            앱에서만 삭제
          </button>
        </div>
      ) : null}

      {isListDetailOpen ? (
      <div className="day-gallery-view" ref={recordsSectionRef} data-highlighted={highlightedSection === "records" ? "true" : "false"}>
        {shouldShowEmptyList ? (
          <div className="empty-day-note">
            {point.isBirth
              ? "아직 이 날에 연결된 파일은 없지만, LifeLine의 시작점으로 남겨두었습니다."
              : "이 탭에는 아직 보여줄 기록이 없습니다."}
          </div>
        ) : null}

        {isRecordsDetailOpen && galleryDocumentItems.length > 0 ? (
          <div className="gallery-document-strip">
            {galleryDocumentItems.map((item) => (
              <DayRecordCard
                item={item}
                key={item.path}
                compact
                tags={recordTags[getRecordKey(item)] ?? []}
                isSelected={selectedSourcePaths.includes(item.source_path)}
                onAddTag={onAddTag}
                onRemoveTag={onRemoveTag}
                onToggleSelect={toggleSelectedItem}
                onSelectGesture={handleItemSelectionGesture}
                onRequestDelete={(targetItem) => onRequestDelete([targetItem])}
                onViewChat={viewChat}
                onViewDiary={viewDiary}
              />
            ))}
          </div>
        ) : null}

        {isMediaDetailOpen && galleryMediaItems.length > 0 ? (
          <div className="gallery-photo-grid" ref={mediaSectionRef} data-highlighted={highlightedSection === "media" ? "true" : "false"}>
            {galleryMediaItems.map((item) => (
              <div className={`gallery-photo-tile-wrap ${selectedSourcePaths.includes(item.source_path) ? "selected" : ""}`} key={item.path}>
                <label className="file-select-check" onClick={(event) => event.stopPropagation()}>
                  <input
                    type="checkbox"
                    checked={selectedSourcePaths.includes(item.source_path)}
                    onChange={() => toggleSelectedItem(item)}
                  />
                </label>
                <button
                  type="button"
                  className="gallery-photo-tile"
                  onClick={(event) => {
                    if (handleItemSelectionGesture(item, event)) return;
                    openOriginal(item);
                  }}
                >
                  {item.kind === "photo" ? (
                    <PhotoDataPreview item={item} className="gallery-photo-preview" showPlaceholderLabel={false} />
                  ) : (
                    <VideoGalleryTile item={item} />
                  )}
                </button>
                <div className="gallery-file-actions">
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      revealOriginal(item);
                    }}
                  >
                    폴더
                  </button>
                  <button
                    type="button"
                    className="danger-button"
                    onClick={(event) => {
                      event.stopPropagation();
                      onRequestDelete([item]);
                    }}
                  >
                    앱에서만 삭제
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </div>
      ) : null}

      {chatView ? (
        <ChatDayPanel
          chatView={chatView}
          onClose={() => {
            setChatView(null);
            onDetailCardOpenChange(false);
          }}
        />
      ) : null}
      {diaryView ? (
        <DiaryDayPanel
          diaryView={diaryView}
          onClose={() => {
            setDiaryView(null);
            onDetailCardOpenChange(false);
          }}
        />
      ) : null}
      {mapView ? (
        <DayLocationMapModal
          date={point.id}
          mapView={mapView}
          onClose={() => {
            setMapView(null);
            onDetailCardOpenChange(false);
          }}
        />
      ) : null}
      </section>
    </>
  );
}

function LifeEventListItem({
  event,
  category,
  categories,
  onUpdate,
  onRemove
}: {
  event: LifeEvent;
  category: BookmarkCategory;
  categories: BookmarkCategory[];
  onUpdate: (id: string, updates: Pick<LifeEvent, "title" | "description"> & { categoryId?: string }) => void;
  onRemove: (id: string) => void;
}) {
  const [isEditing, setIsEditing] = useState(false);
  const [title, setTitle] = useState(event.title);
  const [description, setDescription] = useState(event.description);
  const [categoryId, setCategoryId] = useState(event.categoryId ?? DEFAULT_BOOKMARK_CATEGORY_ID);

  useEffect(() => {
    setTitle(event.title);
    setDescription(event.description);
    setCategoryId(event.categoryId ?? DEFAULT_BOOKMARK_CATEGORY_ID);
  }, [event.categoryId, event.title, event.description]);

  function submitEdit(formEvent: FormEvent<HTMLFormElement>) {
    formEvent.preventDefault();
    onUpdate(event.id, { title, description, categoryId });
    setIsEditing(false);
  }

  if (isEditing) {
    return (
      <form className="life-event-edit-form" onSubmit={submitEdit}>
        <input value={title} onChange={(inputEvent) => setTitle(inputEvent.target.value)} placeholder="중요한 날 이름" />
        <input value={description} onChange={(inputEvent) => setDescription(inputEvent.target.value)} placeholder="메모" />
        <BookmarkCategorySelect categories={categories} value={categoryId} onChange={setCategoryId} />
        <button type="submit">저장</button>
        <button type="button" onClick={() => setIsEditing(false)}>
          취소
        </button>
      </form>
    );
  }

  return (
    <span style={{ "--category-color": category.color } as CSSProperties}>
      <i className="event-category-dot" aria-hidden="true" />
      <b>{event.title}</b>
      <em>{category.name}</em>
      {event.description ? <small>{event.description}</small> : null}
      <button type="button" onClick={() => setIsEditing(true)}>
        수정
      </button>
      <button type="button" onClick={() => onRemove(event.id)}>
        삭제
      </button>
    </span>
  );
}

function DayDiarySection({
  entries,
  selectedSourcePaths,
  onToggleSelect,
  onRequestDelete
}: {
  entries: InlineDiaryEntry[];
  selectedSourcePaths: string[];
  onToggleSelect: (item: ArchiveItem) => void;
  onRequestDelete: (item: ArchiveItem) => void;
}) {
  const hasMultiple = entries.length > 1;

  function handleDiaryGesture(item: ArchiveItem, event: MouseEvent<HTMLElement>) {
    if (!event.ctrlKey && !event.metaKey && !event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    onToggleSelect(item);
  }

  return (
    <section className="day-diary-section" aria-label="그날의 일기">
      <div className="day-diary-head">
        <div>
          <p className="kicker">DIARY</p>
          <h3>그날의 일기</h3>
        </div>
        <span>{entries.length.toLocaleString()}개</span>
      </div>

      <div className="day-diary-stack">
        {entries.map((entry) => {
          const hasText = Boolean(entry.content?.trim());
          const pageHint = entry.page ?? entry.item.page ?? getDayNumber(entry.item.date);
          const icon = getRecordIconSpec(entry.item);

          return (
            <article
              className={`day-diary-entry ${selectedSourcePaths.includes(entry.item.source_path) ? "selected-record-card" : ""}`}
              key={entry.item.path}
              onClick={(event) => handleDiaryGesture(entry.item, event)}
            >
              <label className="file-select-check record-select-check">
                <input
                  type="checkbox"
                  checked={selectedSourcePaths.includes(entry.item.source_path)}
                  onChange={() => onToggleSelect(entry.item)}
                />
              </label>
              <div className="record-title-line diary-title-line">
                <RecordTypeIcon icon={icon} />
                <div>
                  <span className="record-kind-badge">{icon.label}</span>
                  {hasMultiple ? <strong>{getRecordTitle(entry.item)}</strong> : null}
                </div>
              </div>
              <small>
                {getRecordSubtitle(entry.item)}
                {pageHint ? ` · PDF ${pageHint}쪽 후보` : ""}
              </small>

              {entry.isLoading ? <p className="diary-loading-note">일기를 읽는 중입니다.</p> : null}

              {!entry.isLoading && hasText ? (
                <pre>{entry.content}</pre>
              ) : null}

              {!entry.isLoading && !hasText ? (
                <div className="diary-fallback-note">
                  <p>
                    이 일기는 아직 앱 안에서 텍스트 전문을 읽지 못했습니다. PDF가 이미지형이거나 날짜 구분이 깨져 있을 가능성이 큽니다.
                  </p>
                  {entry.error ? <small>{entry.error}</small> : null}
                </div>
              ) : null}

              <div className="record-actions">
                <button type="button" onClick={() => openOriginal(entry.item)}>
                  원본 열기
                </button>
                <button type="button" onClick={() => revealOriginal(entry.item)}>
                  폴더에서 보기
                </button>
                <button type="button" className="danger-button" onClick={() => onRequestDelete(entry.item)}>
                  앱에서만 삭제
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

function ButtonIcon({ src, label }: { src: string; label: string }) {
  const [isMissing, setIsMissing] = useState(false);

  return (
    <>
      {isMissing ? (
        <span className="ui-icon-button-fallback" aria-hidden="true">
          {label}
        </span>
      ) : (
        <img
          className="ui-icon-button-image"
          src={src}
          alt=""
          aria-hidden="true"
          onError={() => setIsMissing(true)}
        />
      )}
      <span className="ui-icon-button-tooltip" aria-hidden="true">
        {label}
      </span>
    </>
  );
}

function RecordTypeIcon({
  icon,
  className = ""
}: {
  icon: (typeof RECORD_ICON_REGISTRY)[RecordIconId] & { id: RecordIconId };
  className?: string;
}) {
  return (
    <span
      className={`record-type-icon ${className}`}
      data-icon={icon.id}
      title={icon.label}
      aria-label={icon.label}
    >
      {icon.assetPath ? <img src={icon.assetPath} alt="" aria-hidden="true" /> : null}
      <span aria-hidden="true">{icon.glyph}</span>
    </span>
  );
}

function DayRecordCard({
  item,
  compact = false,
  tags = [],
  isSelected = false,
  onAddTag,
  onRemoveTag,
  onToggleSelect,
  onSelectGesture,
  onRequestDelete,
  onViewChat,
  onViewDiary
}: {
  item: ArchiveItem;
  compact?: boolean;
  tags?: string[];
  isSelected?: boolean;
  onAddTag?: (item: ArchiveItem, tag: string) => void;
  onRemoveTag?: (item: ArchiveItem, tag: string) => void;
  onToggleSelect?: (item: ArchiveItem) => void;
  onSelectGesture?: (item: ArchiveItem, event: MouseEvent<HTMLElement>) => boolean;
  onRequestDelete?: (item: ArchiveItem) => void;
  onViewChat: (item: ArchiveItem) => void;
  onViewDiary: (item: ArchiveItem) => void;
}) {
  const [tagInput, setTagInput] = useState("");
  const icon = getRecordIconSpec(item);

  function submitTag(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onAddTag?.(item, tagInput);
    setTagInput("");
  }

  return (
    <article
      className={`record-card day-record-card ${hasVisualPreview(item) ? "" : "text-record-card"} ${
        compact ? "compact-record-card" : ""
      } ${isSelected ? "selected-record-card" : ""}`}
      onClick={(event) => {
        onSelectGesture?.(item, event);
      }}
    >
      {onToggleSelect ? (
        <label className="file-select-check record-select-check">
          <input type="checkbox" checked={isSelected} onChange={() => onToggleSelect(item)} />
        </label>
      ) : null}
      {!compact && hasVisualPreview(item) ? <MediaPreview item={item} /> : null}
      <div className="record-body">
        <div className="record-title-line">
          <RecordTypeIcon icon={icon} />
          <div>
            <span className="record-kind-badge">{icon.label}</span>
            <strong>{getRecordTitle(item)}</strong>
          </div>
        </div>
        <p>
          {getRecordSubtitle(item)} - {formatBytes(item.size)}
          {item.page ? ` - PDF ${item.page}쪽` : ""}
        </p>
        {item.kind === "music" ? <AudioRecordPlayer item={item} /> : null}
        {item.excerpt ? <em>{localizeExcerpt(item.excerpt)}</em> : null}
        {onAddTag ? (
          <div className="record-tag-row">
            {tags.map((tag) => (
              <button type="button" key={tag} onClick={() => onRemoveTag?.(item, tag)}>
                #{tag}
              </button>
            ))}
            <form onSubmit={submitTag}>
              <input value={tagInput} onChange={(event) => setTagInput(event.target.value)} placeholder="태그" />
            </form>
          </div>
        ) : null}
        <div className="record-actions" onClick={(event) => event.stopPropagation()}>
          {item.kind === "diary" ? (
            <button type="button" className="primary-action" onClick={() => onViewDiary(item)}>
              일기 보기
            </button>
          ) : null}
          {item.kind === "chat" ? (
            <button type="button" className="primary-action" onClick={() => onViewChat(item)}>
              채팅 내용 보기
            </button>
          ) : null}
          <button type="button" onClick={() => openOriginal(item)}>
            원본 열기
          </button>
          <button type="button" onClick={() => revealOriginal(item)}>
            폴더에서 보기
          </button>
          {onRequestDelete ? (
            <button type="button" className="danger-button" onClick={() => onRequestDelete(item)}>
              앱에서만 삭제
            </button>
          ) : null}
        </div>
      </div>
    </article>
  );
}

function AudioRecordPlayer({ item }: { item: ArchiveItem }) {
  const [audioUrl, setAudioUrl] = useState<string | null>(() => previewUrlCache.get(item.source_path) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    let isAlive = true;
    const cachedUrl = previewUrlCache.get(item.source_path);

    if (cachedUrl) {
      setAudioUrl(cachedUrl);
      return;
    }

    setIsLoading(true);
    setError(null);
    invoke<string>("get_file_data_url", { path: item.source_path })
      .then((url) => {
        if (!isAlive) return;
        rememberPreviewUrl(item.source_path, url);
        setAudioUrl(url);
      })
      .catch((loadError) => {
        if (!isAlive) return;
        setError(loadError instanceof Error ? loadError.message : String(loadError));
      })
      .finally(() => {
        if (isAlive) setIsLoading(false);
      });

    return () => {
      isAlive = false;
    };
  }, [item.source_path]);

  return (
    <div className="audio-record-player">
      {audioUrl ? <audio controls src={audioUrl} preload="metadata" /> : null}
      {isLoading ? <span>음악을 불러오는 중입니다.</span> : null}
      {error ? <span>앱 안에서 재생하지 못했습니다. 원본 열기로 확인해 주세요.</span> : null}
    </div>
  );
}

function DiaryRecordCard({
  item,
  compact = false
}: {
  item: ArchiveItem;
  compact?: boolean;
}) {
  const [isExpanded, setIsExpanded] = useState(false);
  const [content, setContent] = useState<string | null>(null);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const icon = getRecordIconSpec(item);

  async function loadInlineFilePreview(pageHint?: number | null) {
    const cachedUrl = previewUrlCache.get(item.source_path);
    if (cachedUrl) {
      setPdfUrl(buildFilePreviewUrl(cachedUrl, item, pageHint));
      return;
    }

    try {
      const url = await invoke<string>("get_file_data_url", { path: item.source_path });
      rememberPreviewUrl(item.source_path, url);
      setPdfUrl(buildFilePreviewUrl(url, item, pageHint));
    } catch (previewError) {
      setPdfError(previewError instanceof Error ? previewError.message : String(previewError));
    }
  }

  async function toggleExpanded() {
    if (isExpanded) {
      setIsExpanded(false);
      return;
    }

    setIsExpanded(true);

    if (content || pdfUrl || isLoading) return;

    setIsLoading(true);
    setError(null);
    setPdfError(null);

    try {
      const diaryContent = await invoke<DiaryDayContent>("get_diary_day_content", {
        path: item.source_path,
        date: item.date,
        pageHint: item.page ?? getDayNumber(item.date)
      });

      const text = diaryContent.content?.trim() || null;
      setContent(text);

      if (!text) {
        await loadInlineFilePreview(diaryContent.page ?? item.page ?? getDayNumber(item.date));
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
      await loadInlineFilePreview(item.page ?? getDayNumber(item.date));
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <article className={`record-card day-record-card text-record-card diary-record-card ${compact ? "compact-record-card" : ""}`}>
      <div className="record-body">
        <div className="record-title-line">
          <RecordTypeIcon icon={icon} />
          <div>
            <span className="record-kind-badge">{icon.label}</span>
            <strong>{getRecordTitle(item)}</strong>
          </div>
        </div>
        <p>
          {getRecordSubtitle(item)} - {formatBytes(item.size)}
          {item.page ? ` - PDF ${item.page}쪽` : ""}
        </p>
        {!isExpanded && item.excerpt ? <em>{localizeExcerpt(item.excerpt)}</em> : null}
        {isExpanded ? (
          <div className="inline-diary-content">
            {isLoading ? <p>일기 전문을 불러오는 중입니다.</p> : null}
            {!isLoading && content ? <pre>{content}</pre> : null}
            {!isLoading && !content && pdfUrl ? (
              <div className="inline-pdf-preview">
                <p>텍스트 추출은 어려웠지만, 원본 PDF를 앱 안에서 바로 띄웠습니다.</p>
                <iframe src={pdfUrl} title={`${item.date} 일기 PDF`} />
              </div>
            ) : null}
            {!isLoading && !content && !pdfUrl ? (
              <p>
                이 일기는 텍스트를 직접 분리하지 못했습니다.
                {pdfError ? " 앱 안 미리보기도 실패해서 원본 열기로 확인해 주세요." : " 원본을 앱 안에서 준비하는 중이거나, 원본 열기로 확인해 주세요."}
              </p>
            ) : null}
            {error ? <small>{error}</small> : null}
            {pdfError ? <small>{pdfError}</small> : null}
          </div>
        ) : null}
        <div className="record-actions">
          <button type="button" className="primary-action" onClick={toggleExpanded}>
            {isExpanded ? "접기" : "전문 펼치기"}
          </button>
          <button type="button" onClick={() => openOriginal(item)}>
            원본 열기
          </button>
          <button type="button" onClick={() => revealOriginal(item)}>
            폴더에서 보기
          </button>
        </div>
      </div>
    </article>
  );
}

function VideoGalleryTile({ item }: { item: ArchiveItem }) {
  return (
    <div className="gallery-video-preview" aria-label="영상 기록">
      <span>▶</span>
      <strong>{summarizeMediaName(item.name)}</strong>
    </div>
  );
}

function CalendarView({
  year,
  month,
  points,
  archiveItems,
  onSelect,
  onMoveMonth,
  onChangeMonth
}: {
  year: number;
  month: number;
  points: TimelinePoint[];
  archiveItems: ArchiveItem[];
  onSelect: (point: TimelinePoint) => void;
  onMoveMonth: (offset: number) => void;
  onChangeMonth: (year: number, month: number) => void;
}) {
  const pointByDate = useMemo(() => new Map(points.map((point) => [point.id, point])), [points]);
  const availableYears = useMemo(() => getAvailableYears(archiveItems, year), [archiveItems, year]);
  const firstWeekday = new Date(year, month - 1, 1).getDay();
  const totalDays = new Date(year, month, 0).getDate();
  const cells = [
    ...Array.from({ length: firstWeekday }, (_, index) => ({ id: `blank-${index}`, day: null as number | null })),
    ...Array.from({ length: totalDays }, (_, index) => ({ id: `day-${index + 1}`, day: index + 1 }))
  ];
  const weekdays = ["일", "월", "화", "수", "목", "금", "토"];

  return (
    <div className="calendar-view" aria-label={`${year}년 ${month}월 달력`}>
      <div className="calendar-nav">
        <button type="button" onClick={() => onMoveMonth(-1)} aria-label="이전 달">
          이전 달
        </button>
        <div className="calendar-current">
          <strong>{year}년 {month}월</strong>
          <span>{points.length.toLocaleString()}일에 기록이 있습니다</span>
        </div>
        <button type="button" onClick={() => onMoveMonth(1)} aria-label="다음 달">
          다음 달
        </button>
      </div>

      <div className="calendar-jump">
        <label>
          <span>연도</span>
          <span className="select-shell">
            <select value={year} onChange={(event) => onChangeMonth(Number(event.target.value), month)}>
              {availableYears.map((availableYear) => (
                <option value={availableYear} key={availableYear}>
                  {availableYear}
                </option>
              ))}
            </select>
          </span>
        </label>
        <label>
          <span>월</span>
          <span className="select-shell">
            <select value={month} onChange={(event) => onChangeMonth(year, Number(event.target.value))}>
              {Array.from({ length: 12 }, (_, index) => index + 1).map((availableMonth) => (
                <option value={availableMonth} key={availableMonth}>
                  {availableMonth}월
                </option>
              ))}
            </select>
          </span>
        </label>
      </div>

      <div className="calendar-weekdays">
        {weekdays.map((weekday) => (
          <span key={weekday}>{weekday}</span>
        ))}
      </div>

      <div className="calendar-grid">
        {cells.map((cell) => {
          if (!cell.day) return <span className="calendar-empty-cell" key={cell.id} />;

          const date = `${year}-${String(month).padStart(2, "0")}-${String(cell.day).padStart(2, "0")}`;
          const point = pointByDate.get(date);

          return (
            <button
              type="button"
              className="calendar-day"
              data-has-records={point ? "true" : "false"}
              key={cell.id}
              disabled={!point}
              onClick={() => point && onSelect(point)}
              title={point ? `${date}: ${point.count}개 기록` : `${date}: 기록 없음`}
            >
              <strong>{cell.day}</strong>
              {point ? (
                <>
                  <small>{point.count}</small>
                  <span className="calendar-kind-marks">
                    {point.kinds.map((kind) => (
                      <i data-kind={kind} key={kind} />
                    ))}
                  </span>
                </>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function HelpTour({ steps, onClose }: { steps: HelpTourStep[]; onClose: () => void }) {
  const [viewport, setViewport] = useState(() => ({
    width: typeof window === "undefined" ? 1200 : window.innerWidth,
    height: typeof window === "undefined" ? 800 : window.innerHeight
  }));
  const [targets, setTargets] = useState<Array<{ step: HelpTourStep; rect: DOMRect }>>([]);
  const [activeGuideId, setActiveGuideId] = useState<string | null>(null);

  useEffect(() => {
    function updateTargets() {
      if (typeof window === "undefined") return;
      const nextViewport = { width: window.innerWidth, height: window.innerHeight };
      const guideSteps = getMainHelpGuideSteps(steps);
      setViewport(nextViewport);
      setTargets(
        guideSteps
          .map((step) => {
            const target = document.querySelector<HTMLElement>(`[data-tour-id="${step.targetId}"]`);
            if (!target) return null;
            const rect = target.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0 || rect.bottom < 0 || rect.top > nextViewport.height || rect.right < 0 || rect.left > nextViewport.width) {
              return null;
            }
            return { step, rect };
          })
          .filter((target): target is { step: HelpTourStep; rect: DOMRect } => Boolean(target))
          .slice(0, nextViewport.width < 900 ? 6 : 10)
      );
    }

    updateTargets();
    window.addEventListener("resize", updateTargets);
    window.addEventListener("scroll", updateTargets, true);

    return () => {
      window.removeEventListener("resize", updateTargets);
      window.removeEventListener("scroll", updateTargets, true);
    };
  }, [steps]);

  useEffect(() => {
    function closeOnEscape(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    }

    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  const markerTargets = getHelpGuideMarkers(targets, viewport);
  const activeTarget = markerTargets.find(({ target }) => target.step.id === activeGuideId) ?? null;
  const activeSpotlightRadius = activeTarget ? Math.min(34, Math.max(18, activeTarget.target.rect.height / 2 + 8)) : 24;

  return createPortal(
    <div className="help-tour-layer help-guide-layer" data-has-active-guide={activeGuideId ? "true" : "false"} role="dialog" aria-modal="true" aria-label="LifeLine 전체 가이드" onMouseDown={(event) => {
      if (event.target instanceof HTMLElement && event.target.classList.contains("help-guide-dim")) onClose();
    }}>
      <div className="help-guide-dim" />
      {!activeTarget ? <span className="help-guide-intro-dim" aria-hidden="true" /> : null}
      <section className="help-guide-hero" onMouseDown={(event) => event.stopPropagation()}>
        <span>LifeLine</span>
        <p>사진, 일기, 채팅, 영상, 위치 기록을 날짜별로 모아 내 시간이 어떻게 쌓였는지 보는 개인 생애 아카이브입니다.</p>
      </section>
      {activeTarget ? (
        <>
          <span
            className="help-guide-focus-dim"
            style={{
              left: `${Math.max(10, activeTarget.target.rect.left - 10)}px`,
              top: `${Math.max(10, activeTarget.target.rect.top - 10)}px`,
              width: `${activeTarget.target.rect.width + 20}px`,
              height: `${activeTarget.target.rect.height + 20}px`,
              "--spotlight-radius": `${activeSpotlightRadius}px`
            } as CSSProperties}
            aria-hidden="true"
          />
          <span
            className="help-guide-target-highlight"
            style={{
              left: `${Math.max(12, activeTarget.target.rect.left - 8)}px`,
              top: `${Math.max(12, activeTarget.target.rect.top - 8)}px`,
              width: `${activeTarget.target.rect.width + 16}px`,
              height: `${activeTarget.target.rect.height + 16}px`,
              "--spotlight-radius": `${activeSpotlightRadius}px`
            } as CSSProperties}
            aria-hidden="true"
          />
          <svg className="help-tour-line help-guide-lines" viewBox={`0 0 ${viewport.width} ${viewport.height}`} aria-hidden="true">
            {(() => {
              const linePoints = getHelpGuideMarkerLinePoints(activeTarget.target.rect, activeTarget.markerPosition);
              return (
                <path
                  d={`M ${linePoints.x1} ${linePoints.y1} L ${linePoints.x2} ${linePoints.y2}`}
                  key={`${activeTarget.target.step.id}-line`}
                />
              );
            })()}
          </svg>
        </>
      ) : null}
      {markerTargets.map(({ target, markerPosition }, index) => (
        <button
          type="button"
          className={`help-guide-marker ${activeGuideId === target.step.id ? "active" : ""}`}
          key={`${target.step.id}-marker`}
          style={{
            left: `${markerPosition.left}px`,
            top: `${markerPosition.top}px`
          }}
          onMouseEnter={() => setActiveGuideId(target.step.id)}
          onFocus={() => setActiveGuideId(target.step.id)}
          onMouseLeave={() => setActiveGuideId(null)}
          onBlur={() => setActiveGuideId(null)}
          onMouseDown={(event) => event.stopPropagation()}
          aria-label={`${index + 1}. ${target.step.title}`}
        >
          {index + 1}
        </button>
      ))}
      <section className="help-guide-panel" onMouseDown={(event) => event.stopPropagation()}>
        {markerTargets.map(({ target }, index) => (
          <article
            className={`help-guide-card ${activeGuideId === target.step.id ? "active" : ""}`}
            key={target.step.id}
            onMouseEnter={() => setActiveGuideId(target.step.id)}
            onFocus={() => setActiveGuideId(target.step.id)}
            onMouseLeave={() => setActiveGuideId(null)}
            onBlur={() => setActiveGuideId(null)}
            tabIndex={0}
          >
            <span>{index + 1}</span>
            <div>
              <h3>{target.step.title}</h3>
              <p>{target.step.body}</p>
            </div>
          </article>
        ))}
      </section>
      <aside className="help-guide-legend" onMouseDown={(event) => event.stopPropagation()} aria-label="기록 종류 색 점 안내">
        <b>색 점의 의미</b>
        <p>시간선 아래 작은 색 점은 그 시기에 남아 있는 기록 종류를 보여줍니다.</p>
        <p className="help-guide-legend-note">양옆 가장자리의 은은한 빛은 그 방향에 이어지는 기록이 있다는 신호입니다.</p>
        <div>
          <span data-kind="photo">사진/영상</span>
          <span data-kind="diary">일기</span>
          <span data-kind="chat">채팅</span>
          <span data-kind="calendar">일정</span>
          <span data-kind="music">음악</span>
        </div>
      </aside>
      <button type="button" className="help-guide-close" onClick={onClose}>
        닫기
      </button>
    </div>,
    document.body
  );
}

function getMainHelpGuideSteps(steps: HelpTourStep[]) {
  return steps.flatMap((step) => {
    if (step.id === "intro" || step.id === "life-map") return [];
    if (step.id === "time-travel") {
      return [
        {
          ...step,
          id: "journey",
          title: "시간여행 / 생애지도",
          body: "시간여행은 연도·월·일로 들어가고, 생애지도는 삶 전체의 흐름을 한눈에 봅니다."
        }
      ];
    }
    const labels: Record<string, Pick<HelpTourStep, "title" | "body">> = {
      search: {
        title: "기억 검색",
        body: "단어, 사람, 파일명으로 관련 기록이 남아 있는 날짜를 찾습니다."
      },
      filter: {
        title: "필터",
        body: "기록 종류, 날짜, 대화 대상 같은 조건으로 시간선을 좁혀 봅니다."
      },
      stats: {
        title: "흔적",
        body: "기록이 많이 남은 날과 사진이 많았던 날처럼 삶의 패턴을 모아 봅니다."
      },
      event: {
        title: "중요한 날",
        body: "기억하고 싶은 날을 북마크처럼 남기고 시간선에서 다시 찾습니다."
      },
      path: {
        title: "기록 추가",
        body: "사진, 일기, 채팅, 캘린더 파일을 가져와 LifeLine에 반영합니다."
      },
      settings: {
        title: "설정",
        body: "사운드, 개인정보 모드, 단축키와 데이터 관리 옵션을 조정합니다."
      },
      timeline: {
        title: "점과 빛",
        body: "밝고 큰 점은 기록이 많은 시기, 작은 색 점은 기록 종류를 의미합니다."
      }
    };
    if (step.id === "today") {
      return [{
        ...step,
        title: "오늘의 기억",
        body: "오늘과 같은 날짜에 남아 있던 지난 기록을 꺼내 봅니다."
      }];
    }
    return [{ ...step, ...(labels[step.id] ?? {}) }];
  });
}

function getHelpGuideMarkers(
  targets: Array<{ step: HelpTourStep; rect: DOMRect }>,
  viewport: { width: number; height: number }
) {
  const markerSize = 28;
  const margin = 12;
  const customOffset: Record<string, { x: number; y: number }> = {
    journey: { x: -4, y: -20 },
    filter: { x: -4, y: -20 },
    stats: { x: -4, y: -20 },
    event: { x: -4, y: -20 },
    path: { x: -4, y: -20 },
    search: { x: -4, y: -20 },
    settings: { x: -4, y: -20 },
    today: { x: -4, y: -20 },
    unknown: { x: -4, y: -20 },
    timeline: { x: -markerSize / 2, y: -42 }
  };

  return targets.map((target) => {
    const offset = customOffset[target.step.id] ?? { x: 8, y: -18 };
    const preferredLeft = target.step.id === "timeline"
      ? target.rect.left + target.rect.width / 2 + offset.x
      : target.rect.left + target.rect.width / 2 - markerSize / 2 + offset.x;
    const preferredTop = target.rect.top + offset.y;

    return {
      target,
      markerPosition: {
        left: Math.round(Math.min(Math.max(margin, preferredLeft), viewport.width - markerSize - margin)),
        top: Math.round(Math.min(Math.max(margin, preferredTop), viewport.height - markerSize - margin)),
        size: markerSize
      }
    };
  });
}

function getHelpGuideMarkerLinePoints(
  targetRect: DOMRect,
  markerPosition: { left: number; top: number; size: number }
) {
  return {
    x1: Math.round(targetRect.left + targetRect.width / 2),
    y1: Math.round(targetRect.top + targetRect.height / 2),
    x2: Math.round(markerPosition.left + markerPosition.size / 2),
    y2: Math.round(markerPosition.top + markerPosition.size / 2)
  };
}

function getHelpGuideLayout(
  targets: Array<{ step: HelpTourStep; rect: DOMRect }>,
  viewport: { width: number; height: number }
) {
  const margin = viewport.width < 900 ? 12 : 22;
  const width = Math.min(viewport.width < 900 ? 190 : 230, Math.max(164, viewport.width - margin * 2));
  const heightEstimate = viewport.height < 520 ? 92 : 104;
  const bottom = Math.max(margin, viewport.height - heightEstimate - margin);
  const middle = Math.max(margin, Math.round((viewport.height - heightEstimate) / 2));
  const x = {
    left: margin,
    leftMid: Math.round(viewport.width * 0.18),
    center: Math.round((viewport.width - width) / 2),
    rightMid: Math.round(viewport.width * 0.64),
    right: viewport.width - width - margin
  };
  const y = {
    top: margin,
    upper: Math.round(viewport.height * 0.25),
    middle,
    lower: Math.round(viewport.height * 0.58),
    bottom
  };
  const preferredSlot: Record<string, { left: number; top: number }> = {
    journey: { left: x.left, top: y.upper },
    path: { left: x.rightMid, top: y.top },
    settings: { left: x.right, top: y.upper },
    search: { left: x.rightMid, top: y.middle },
    filter: { left: x.leftMid, top: y.upper },
    stats: { left: x.leftMid, top: y.bottom },
    event: { left: x.rightMid, top: y.bottom },
    timeline: { left: x.center, top: y.bottom }
  };
  const slots = [
    { left: x.left, top: y.top },
    { left: x.center, top: y.top },
    { left: x.right, top: y.top },
    { left: x.left, top: y.upper },
    { left: x.right, top: y.upper },
    { left: x.leftMid, top: y.middle },
    { left: x.center, top: y.middle },
    { left: x.rightMid, top: y.middle },
    { left: x.left, top: y.bottom },
    { left: x.center, top: y.bottom },
    { left: x.right, top: y.bottom },
    { left: x.leftMid, top: y.bottom },
    { left: x.rightMid, top: y.bottom }
  ];
  const placed: Array<{ left: number; top: number; width: number; height: number }> = [];

  return targets.map((target, index) => {
    const preferred = preferredSlot[target.step.id] ?? slots[index % slots.length];
    const candidates = [preferred, ...slots];
    let selected = candidates[0];
    let bestScore = Number.POSITIVE_INFINITY;

    candidates.forEach((candidate) => {
      const clamped = {
        left: Math.round(Math.min(Math.max(margin, candidate.left), viewport.width - width - margin)),
        top: Math.round(Math.min(Math.max(margin, candidate.top), viewport.height - heightEstimate - margin))
      };
      const candidateBox = { ...clamped, width, height: heightEstimate };
      const overlaps = placed.some((box) => boxesOverlap(candidateBox, box, 12));
      const targetCenterX = target.rect.left + target.rect.width / 2;
      const targetCenterY = target.rect.top + target.rect.height / 2;
      const distanceScore = Math.abs(clamped.left + width / 2 - targetCenterX) + Math.abs(clamped.top + 34 - targetCenterY);
      const preferredScore = Math.abs(clamped.left - preferred.left) + Math.abs(clamped.top - preferred.top);
      const score = distanceScore * 0.15 + preferredScore + (overlaps ? 100000 : 0);
      if (score < bestScore) {
        selected = clamped;
        bestScore = score;
      }
    });

    placed.push({ ...selected, width, height: heightEstimate });
    return {
      target,
      labelPosition: {
        left: selected.left,
        top: selected.top,
        width
      }
    };
  });
}

function boxesOverlap(
  a: { left: number; top: number; width: number; height: number },
  b: { left: number; top: number; width: number; height: number },
  gap: number
) {
  return !(
    a.left + a.width + gap < b.left ||
    b.left + b.width + gap < a.left ||
    a.top + a.height + gap < b.top ||
    b.top + b.height + gap < a.top
  );
}

function getHelpGuideLinePoints(
  targetRect: DOMRect,
  labelPosition: { left: number; top: number; width: number }
) {
  const targetCenterX = targetRect.left + targetRect.width / 2;
  const targetCenterY = targetRect.top + targetRect.height / 2;
  const labelCenterX = labelPosition.left + labelPosition.width / 2;
  const labelCenterY = labelPosition.top + 38;

  return {
    x1: Math.round(targetCenterX),
    y1: Math.round(targetCenterY),
    x2: Math.round(labelCenterX),
    y2: Math.round(labelCenterY)
  };
}

function ChatDayPanel({
  chatView,
  onClose
}: {
  chatView: {
    item: ArchiveItem;
    messages: ChatMessage[];
    isLoading: boolean;
    error: string | null;
  };
  onClose: () => void;
}) {
  return createPortal(
    <aside className="chat-day-panel">
      <div className="chat-day-header">
        <div>
          <p className="kicker">채팅 기록</p>
          <h3>{chatView.item.date}</h3>
          <span>{chatView.item.name}</span>
        </div>
        <button type="button" onClick={onClose}>
          닫기
        </button>
      </div>

      {chatView.isLoading ? <p className="chat-loading">그날의 메시지를 정리하는 중입니다...</p> : null}
      {chatView.error ? <p className="chat-error">{chatView.error}</p> : null}

      {!chatView.isLoading && !chatView.error ? (
        <div className="chat-message-list">
          {chatView.messages.length === 0 ? (
            <p className="chat-empty">이 날짜에서 보여줄 메시지를 찾지 못했습니다.</p>
          ) : (
            chatView.messages.map((message, index) => (
              <article className={`chat-message ${message.author ? "" : "continued"}`} key={`${message.time}-${index}`}>
                {message.author ? (
                  <div>
                    <strong>{message.author}</strong>
                    <span>{message.time}</span>
                  </div>
                ) : null}
                <p>{message.content}</p>
              </article>
            ))
          )}
        </div>
      ) : null}
    </aside>,
    document.body
  );
}

function ProgressMeter({ progress }: { progress: ScanProgress | null }) {
  const total = progress?.total ?? 0;
  const processed = progress?.processed ?? 0;
  const percent = total > 0 ? Math.round((processed / total) * 100) : 4;
  const filename = progress?.current_path.split(/[\\/]/).pop();

  return (
    <div className="progress-meter" aria-label="스캔 진행률">
      <div className="progress-label">
        <span>{total > 0 ? `${processed} / ${total}` : "파일 목록 확인 중"}</span>
        <strong>{total > 0 ? `${percent}%` : "..."}</strong>
      </div>
      <div className="progress-track">
        <span style={{ width: `${Math.max(percent, 4)}%` }} />
      </div>
      {filename && filename !== "done" ? <small>{filename}</small> : null}
    </div>
  );
}

function getDirectImportFlowState(progress: DirectImportProgress | null): DirectImportFlowState {
  if (!progress) return "idle";
  if (!progress.isComplete) return "waiting";
  if (progress.removedCount !== undefined) return "removed";

  const reports = progress.fileReports ?? [];
  const unknownCount = progress.unknownCount ?? reports.filter((report) => report.status === "unknown").length;

  if (progress.addedCount > 0) return "added";
  if (unknownCount > 0) return "unknown";
  if (progress.errorCount > 0) return "failed";
  if (progress.skippedCount > 0) return "duplicate";
  return "empty";
}

function AnalysisMeter({ progress }: { progress: AnalysisProgress }) {
  const percent = progress.total > 0 ? Math.round((progress.processed / progress.total) * 100) : 0;
  const filename = progress.current_path.split(/[\\/]/).pop();

  return (
    <div className="progress-meter analysis-meter" aria-label="일기 분석 진행률">
      <div className="progress-label">
        <span>일기 분석 {progress.processed} / {progress.total}</span>
        <strong>{percent}%</strong>
      </div>
      <div className="progress-track">
        <span style={{ width: `${Math.max(percent, 5)}%` }} />
      </div>
      {filename && filename !== "done" ? <small>{filename}</small> : <small>분석 결과를 캐시에 저장했습니다.</small>}
    </div>
  );
}

function DirectImportMeter({
  progress,
  onRemoveImport,
  onDismiss
}: {
  progress: DirectImportProgress;
  onRemoveImport?: (importId: string) => void;
  onDismiss?: () => void;
}) {
  const percent = progress.total > 0 ? Math.round((progress.processed / progress.total) * 100) : 4;
  const displayProcessed = progress.isComplete ? progress.processed : Math.min(progress.total, progress.processed + 1);
  const filename = progress.currentPath.split(/[\\/]/).pop();
  const reports = progress.fileReports ?? [];
  const issueReports = reports.filter((report) => report.status === "failed" || report.status === "unknown");
  const visibleReports = issueReports.slice(0, 4);
  const hiddenReportCount = Math.max(0, issueReports.length - visibleReports.length);
  const unknownCount = progress.unknownCount ?? reports.filter((report) => report.status === "unknown").length;
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!progress.autoDismissAt) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [progress.autoDismissAt]);
  const dismissSecondsLeft = progress.autoDismissAt ? Math.max(0, Math.ceil((progress.autoDismissAt - now) / 1000)) : null;
  const rangeText =
    progress.recordRange?.oldest && progress.recordRange?.latest
      ? `${progress.recordRange.oldest} ~ ${progress.recordRange.latest}`
      : "날짜 미확인";
  const canRemoveImportedRecords = progress.isComplete && progress.importRecordId && onRemoveImport;
  const removedCount = progress.removedCount ?? 0;
  const resultState = removedCount > 0 || progress.removedCount === 0
    ? "removed"
    : progress.errorCount > 0 || unknownCount > 0
      ? "warning"
      : progress.addedCount > 0
        ? "added"
        : progress.skippedCount > 0
          ? "duplicate"
          : "empty";
  const resultSummaryText = progress.isComplete
    ? removedCount > 0
      ? `방금 가져온 기록 ${removedCount.toLocaleString()}개를 앱에서 제거했습니다.`
      : progress.removedCount === 0
        ? "이미 LifeLine에서 제거된 기록입니다."
        : progress.addedCount > 0
      ? `새 기록 ${progress.addedCount.toLocaleString()}개를 추가했습니다.`
      : progress.skippedCount > 0 && progress.errorCount === 0 && unknownCount === 0
        ? "이미 추가된 기록입니다."
        : progress.errorCount > 0 || unknownCount > 0
          ? `가져오지 못한 항목이 ${(progress.errorCount + unknownCount).toLocaleString()}개 있습니다.`
          : "추가된 새 기록이 없습니다."
    : filename
      ? `${filename} 처리 중입니다.`
      : "기록을 처리하는 중입니다.";
  const resultTitleText =
    resultState === "removed"
      ? "가져온 기록을 정리했습니다"
      : resultState === "added"
        ? "새 기록을 추가했습니다"
        : resultState === "duplicate"
          ? "이미 가져온 기록입니다"
          : resultState === "warning"
            ? "확인이 필요한 항목이 있습니다"
            : "추가된 새 기록이 없습니다";
  const resultDetailText =
    resultState === "duplicate"
      ? "이 항목은 LifeLine에 이미 남아 있어 새로 추가하지 않았습니다."
      : resultState === "added"
        ? "이번에 새로 들어온 기록만 시간선에 반영했습니다."
        : resultState === "warning"
          ? "실패하거나 미확인으로 남은 항목은 아래에서 확인할 수 있습니다."
          : resultSummaryText;
  const resultIconText =
    resultState === "added"
      ? "+"
      : resultState === "duplicate"
        ? "↺"
        : resultState === "warning"
          ? "!"
          : resultState === "removed"
            ? "−"
            : "·";
  const flowState = getDirectImportFlowState(progress);
  const memoryOrbState =
    flowState === "waiting" || flowState === "added" || flowState === "unknown" || flowState === "failed" || flowState === "removed"
      ? flowState
      : "sink";
  const memoryOrbKey = [
    progress.title,
    progress.currentPath,
    progress.isComplete ? "done" : "working",
    progress.addedCount,
    progress.skippedCount,
    progress.errorCount,
    unknownCount,
    progress.removedCount ?? ""
  ].join("-");

  return (
    <div className="progress-meter direct-import-meter" data-result={progress.isComplete ? resultState : "working"} aria-label="파일 직접 추가 상태">
      <div key={memoryOrbKey} className="direct-import-memory-orb" data-state={memoryOrbState} aria-hidden="true">
        <span />
        <i />
        <i />
        <i />
        <i />
        <i />
        <i />
      </div>
      <div className="progress-label">
        <span>
          {removedCount > 0
            ? "방금 가져온 기록 제거 완료"
            : progress.removedCount === 0
              ? "직접 추가 기록 제거 확인"
              : progress.isComplete
                ? resultState === "duplicate"
                  ? `${progress.title} 중복 확인`
                  : `${progress.title} 추가 완료`
                : `${progress.title} 처리 중${progress.total > 1 ? ` · ${displayProcessed.toLocaleString()} / ${progress.total.toLocaleString()}` : ""}`}
        </span>
        <span className="progress-label-status">
          {dismissSecondsLeft !== null ? <em>{dismissSecondsLeft}초 뒤 닫힘</em> : null}
          <strong>{progress.total > 0 ? `${Math.max(percent, 4)}%` : "..."}</strong>
        </span>
      </div>
      <div className="progress-track">
        <span style={{ width: `${Math.max(percent, 4)}%` }} />
      </div>
      {!progress.isComplete ? (
        <div className="direct-import-working-note">
          <span>큰 폴더는 첫 파일 목록을 확인하는 동안 진행률이 잠시 멈춘 것처럼 보일 수 있습니다.</span>
          <button type="button" onClick={onDismiss}>
            창 닫기
          </button>
        </div>
      ) : null}
      {progress.isComplete ? (
        <div className="direct-import-state-banner" data-result={resultState}>
          <span aria-hidden="true">{resultIconText}</span>
          <div>
            <strong>{resultTitleText}</strong>
            <small>{resultDetailText}</small>
          </div>
        </div>
      ) : (
        <small className="direct-import-result-line" data-result={resultState}>{resultSummaryText}</small>
      )}
      <div className="direct-import-summary-grid" aria-label="이번 가져오기 결과 요약">
        <span data-status={removedCount > 0 ? "removed" : progress.addedCount > 0 ? "added" : undefined}>
          <b>{removedCount > 0 ? "제거됨" : "추가됨"}</b>{(removedCount > 0 ? removedCount : progress.addedCount).toLocaleString()}개
        </span>
        <span data-status={progress.skippedCount > 0 ? "duplicate" : undefined}><b>중복 제외</b>{progress.skippedCount.toLocaleString()}개</span>
        <span data-status={progress.errorCount > 0 ? "failed" : undefined}><b>실패</b>{progress.errorCount.toLocaleString()}개</span>
        <span data-status={unknownCount > 0 ? "unknown" : undefined}><b>미확인</b>{unknownCount.toLocaleString()}개</span>
      </div>
      <div className="direct-import-range-row" data-has-action={canRemoveImportedRecords ? "true" : "false"}>
        <span className="direct-import-range"><b>기록 범위</b>{rangeText}</span>
        {canRemoveImportedRecords ? (
          <button type="button" className="direct-import-rollback-button" onClick={() => onRemoveImport(progress.importRecordId!)}>
            방금 가져온 기록 앱에서 제거
          </button>
        ) : null}
      </div>
      {visibleReports.length > 0 ? (
        <div className="direct-import-report-list" aria-label="확인이 필요한 가져오기 결과">
          {visibleReports.map((report) => (
            <article key={report.path} data-status={report.status}>
              <b>{getPathFileName(report.path)}</b>
              <span>{getDirectImportReportStatusLabel(report)}</span>
              {report.message ? <small>{report.message}</small> : null}
            </article>
          ))}
          {hiddenReportCount > 0 ? <p>외 {hiddenReportCount.toLocaleString()}개 확인할 항목이 있습니다.</p> : null}
        </div>
      ) : null}
    </div>
  );
}

function getDirectImportReportStatusLabel(report: DirectImportFileReport) {
  if (report.status === "pending") return "대기 중";
  if (report.status === "failed") return `실패 ${report.errorCount.toLocaleString()}개`;
  if (report.status === "unknown") return report.addedCount > 0 ? `미확인 ${report.addedCount.toLocaleString()}개` : "미확인";
  if (report.status === "added") {
    const skipped = report.skippedCount > 0 ? ` · 중복 ${report.skippedCount.toLocaleString()}개` : "";
    return `추가 ${report.addedCount.toLocaleString()}개${skipped}`;
  }
  return report.skippedCount > 0 ? `중복 제외 ${report.skippedCount.toLocaleString()}개` : "추가 없음";
}

function getPathFileName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).pop() || path || "알 수 없는 파일";
}

function ScannedFolderList({ folders, onRemove }: { folders: string[]; onRemove: (folder: string) => void }) {
  if (folders.length === 0) {
    return (
      <div className="scanned-folders empty">
        아직 스캔한 폴더가 없습니다.
      </div>
    );
  }

  return (
    <div className="scanned-folders">
      <strong>스캔한 폴더</strong>
      <ul>
        {folders.map((folder) => (
          <li key={folder}>
            <span>{folder}</span>
            <button type="button" onClick={() => onRemove(folder)}>
              빼기
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function DiaryDayPanel({
  diaryView,
  onClose
}: {
  diaryView: {
    item: ArchiveItem;
    content: string | null;
    page: number | null;
    isLoading: boolean;
    error: string | null;
  };
  onClose: () => void;
}) {
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState(false);
  const hasText = Boolean(diaryView.content?.trim());

  useEffect(() => {
    let isMounted = true;
    setPdfUrl(null);
    setPdfError(false);

    if (diaryView.isLoading || hasText) return;

    const cachedUrl = previewUrlCache.get(diaryView.item.source_path);
    if (cachedUrl) {
      setPdfUrl(buildFilePreviewUrl(cachedUrl, diaryView.item, diaryView.page ?? diaryView.item.page ?? getDayNumber(diaryView.item.date)));
      return;
    }

    invoke<string>("get_file_data_url", { path: diaryView.item.source_path })
      .then((url) => {
        if (!isMounted) return;
        rememberPreviewUrl(diaryView.item.source_path, url);
        setPdfUrl(buildFilePreviewUrl(url, diaryView.item, diaryView.page ?? diaryView.item.page ?? getDayNumber(diaryView.item.date)));
      })
      .catch(() => {
        if (!isMounted) return;
        setPdfError(true);
      });

    return () => {
      isMounted = false;
    };
  }, [diaryView.isLoading, diaryView.item, diaryView.item.date, diaryView.item.page, diaryView.item.source_path, diaryView.page, hasText]);

  return createPortal(
    <aside className="chat-day-panel diary-day-panel">
      <div className="chat-day-header">
        <div>
          <p className="kicker">일기 기록</p>
          <h3>{diaryView.item.date}</h3>
          <span>
            {getRecordSubtitle(diaryView.item)}
            {diaryView.page ? ` · PDF ${diaryView.page}쪽` : ""}
          </span>
        </div>
        <button type="button" onClick={onClose}>
          닫기
        </button>
      </div>

      {diaryView.isLoading ? (
        <p className="chat-empty">일기 내용을 읽는 중입니다.</p>
      ) : null}

      {!diaryView.isLoading && diaryView.error ? (
        <p className="chat-empty">텍스트를 바로 읽지 못했습니다. 아래 PDF 원본으로 확인해 주세요.</p>
      ) : null}

      {!diaryView.isLoading && hasText ? (
        <div className="diary-text-view">
          <pre>{diaryView.content}</pre>
        </div>
      ) : null}

      {!diaryView.isLoading && !hasText ? (
        <div className="diary-pdf-view">
          <p>이 PDF는 텍스트를 직접 뽑기 어려워서 원본 PDF를 앱 안에서 띄웠습니다.</p>
          {pdfUrl ? <iframe src={pdfUrl} title={`${diaryView.item.date} 일기 PDF`} /> : null}
          {!pdfUrl && !pdfError ? <p className="chat-empty">PDF를 불러오는 중입니다.</p> : null}
          {pdfError ? (
            <button type="button" className="primary-action" onClick={() => openOriginal(diaryView.item)}>
              PDF 원본 열기
            </button>
          ) : null}
        </div>
      ) : null}
    </aside>,
    document.body
  );
}

function DayLocationMapModal({
  date,
  mapView,
  onClose
}: {
  date: string;
  mapView: {
    data: DayLocationMapData | null;
    isLoading: boolean;
    error: string | null;
  };
  onClose: () => void;
}) {
  const data = mapView.data;
  const [showRoute, setShowRoute] = useState(true);
  const [showPhotos, setShowPhotos] = useState(true);
  const [showPlaces, setShowPlaces] = useState(true);
  const [tileStyle, setTileStyle] = useState<MapTileStyle>("dark");
  const activeTileConfig = getMapTileConfig(tileStyle);
  const [photoPreviews, setPhotoPreviews] = useState<Record<string, string>>({});
  const mapElementRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const tileLayerRef = useRef<TileLayer | null>(null);
  const activeTileStyleRef = useRef<MapTileStyle | null>(null);
  const layerRef = useRef<LayerGroup | null>(null);
  const photoClusters = useMemo(
    () => getMapPhotoClusters(data?.photo_points ?? []),
    [data?.photo_points]
  );
  const visiblePhotoClusters = useMemo(
    () => photoClusters.slice(0, MAP_PHOTO_MARKER_LIMIT),
    [photoClusters]
  );
  const hiddenPhotoCount = useMemo(
    () => photoClusters.slice(MAP_PHOTO_MARKER_LIMIT).reduce((sum, cluster) => sum + cluster.photos.length, 0),
    [photoClusters]
  );

  useEffect(() => {
    if (!data || mapView.isLoading || mapView.error) return;

    let isAlive = true;
    visiblePhotoClusters
      .filter((cluster) => cluster.photos.length === 1)
      .slice(0, MAP_PHOTO_PREVIEW_LIMIT)
      .forEach((cluster) => {
      const photo = cluster.photos[0];
      if (!photo || photoPreviews[photo.source_path]) return;
      invoke<string>("get_image_data_url", { path: photo.source_path })
        .then((url) => {
          if (!isAlive) return;
          setPhotoPreviews((current) => ({ ...current, [photo.source_path]: url }));
        })
        .catch(() => {
          // GPS가 있는 사진이어도 썸네일을 못 만들 수 있으니 지도 자체는 유지합니다.
        });
    });

    return () => {
      isAlive = false;
    };
  }, [data, mapView.error, mapView.isLoading, photoPreviews, visiblePhotoClusters]);

  useEffect(() => {
    if (!data || mapView.isLoading || mapView.error || !mapElementRef.current) return;

    if (!mapRef.current) {
      mapRef.current = L.map(mapElementRef.current, {
        zoomControl: true,
        attributionControl: true
      });
    }

    if (activeTileStyleRef.current !== tileStyle) {
      tileLayerRef.current?.remove();
      tileLayerRef.current = L.tileLayer(activeTileConfig.url, {
        maxZoom: activeTileConfig.isFallback ? 20 : 22,
        subdomains: ["a", "b", "c", "d"],
        attribution: activeTileConfig.attribution
      }).addTo(mapRef.current);
      activeTileStyleRef.current = tileStyle;
    }

    layerRef.current?.remove();
    const layer = L.layerGroup().addTo(mapRef.current);
    layerRef.current = layer;

    const bounds: L.LatLngExpression[] = [];
    const timelineCoords = data.timeline_points.map((point) => [point.latitude, point.longitude] as L.LatLngExpression);
    bounds.push(...timelineCoords);

    if (showRoute && timelineCoords.length >= 2) {
      L.polyline(timelineCoords, {
        color: tileStyle === "dark" ? "#f2c86f" : "#4f8d85",
        weight: 8,
        opacity: tileStyle === "dark" ? 0.16 : 0.12,
        lineCap: "round",
        lineJoin: "round"
      }).addTo(layer);
      L.polyline(timelineCoords, {
        color: tileStyle === "dark" ? "#f6d27c" : "#266f6b",
        weight: 3,
        opacity: tileStyle === "dark" ? 0.88 : 0.76,
        lineCap: "round",
        lineJoin: "round"
      }).addTo(layer);
    }

    if (showPlaces) {
      data.timeline_points.forEach((point, index) => {
        const isStart = index === 0;
        const isEnd = index === data.timeline_points.length - 1;
        const marker = L.marker([point.latitude, point.longitude], {
          icon: L.divIcon({
            className: `lifeline-map-pin ${isStart ? "start" : ""} ${isEnd ? "end" : ""}`,
            html: `<span>${isStart ? "S" : isEnd ? "E" : "•"}</span>`,
            iconSize: [24, 24],
            iconAnchor: [12, 12]
          })
        });
        marker
          .bindPopup(
            `<strong>${escapeHtml(point.label || (isStart ? "출발점" : isEnd ? "도착점" : "이동 위치"))}</strong><br/>` +
              `${point.time ? `${escapeHtml(point.time)}<br/>` : ""}` +
              `${point.activity_type ? `활동: ${escapeHtml(point.activity_type)}` : ""}`
          )
          .addTo(layer);
      });
    }

    if (showPhotos) {
      visiblePhotoClusters.forEach((cluster) => {
        bounds.push([cluster.latitude, cluster.longitude] as L.LatLngExpression);
        const firstPhoto = cluster.photos[0];
        const preview = firstPhoto ? photoPreviews[firstPhoto.source_path] : null;
        const isCluster = cluster.photos.length > 1;
        const marker = L.marker([cluster.latitude, cluster.longitude], {
          icon: L.divIcon({
            className: `lifeline-map-photo-pin ${isCluster ? "cluster" : ""}`,
            html: isCluster
              ? `<span>${cluster.photos.length}</span>`
              : preview
                ? `<img src="${preview}" alt="" />`
                : `<span>사진</span>`,
            iconSize: isCluster ? [42, 42] : [34, 34],
            iconAnchor: isCluster ? [21, 21] : [17, 17]
          })
        });
        marker
          .bindPopup(
            `<div class="map-photo-popup">` +
              `${preview && !isCluster ? `<img src="${preview}" alt="" />` : ""}` +
              `<strong>${isCluster ? `이 위치의 사진 ${cluster.photos.length}장` : escapeHtml(firstPhoto?.file_name ?? "사진")}</strong>` +
              `${isCluster ? `<small>${cluster.photos.slice(0, 4).map((photo) => escapeHtml(photo.file_name)).join("<br/>")}</small>` : ""}` +
              `${!isCluster && firstPhoto?.taken_at ? `<small>${escapeHtml(firstPhoto.taken_at)}</small>` : ""}` +
              `</div>`
          )
          .addTo(layer);
      });
    }

    if (bounds.length > 0) {
      mapRef.current.fitBounds(L.latLngBounds(bounds), { padding: [34, 34], maxZoom: 16 });
    } else {
      mapRef.current.setView([37.5665, 126.978], 11);
    }

    window.setTimeout(() => mapRef.current?.invalidateSize(), 80);
  }, [data, mapView.error, mapView.isLoading, photoPreviews, showPhotos, showPlaces, showRoute, tileStyle, visiblePhotoClusters]);

  useEffect(() => {
    return () => {
      mapRef.current?.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      activeTileStyleRef.current = null;
      layerRef.current = null;
    };
  }, []);

  return createPortal(
    <div className="location-map-backdrop" onPointerDown={onClose}>
      <section
        className="location-map-modal"
        data-map-style={tileStyle}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <div className="location-map-head">
          <div>
            <p className="kicker">MAP TRACE</p>
            <h3>{date} 이동 지도</h3>
            <p>Google Timeline과 사진 GPS를 같은 날짜 위에 겹쳐 봅니다.</p>
          </div>
          <button type="button" onClick={onClose}>
            닫기
          </button>
        </div>

        {mapView.isLoading ? <p className="location-map-empty">지도 데이터를 정리하는 중입니다.</p> : null}
        {mapView.error ? <p className="location-map-empty">{mapView.error}</p> : null}

        {data && !mapView.isLoading && !mapView.error ? (
          <>
            <div className="location-map-summary">
              <span>방문/좌표 {data.summary.timeline_point_count.toLocaleString()}개</span>
              <span>사진 GPS {data.summary.photo_gps_count.toLocaleString()}장</span>
              <span>방문 장소 {data.summary.place_count.toLocaleString()}곳</span>
              {data.summary.distance_km !== null ? <span>약 {data.summary.distance_km.toFixed(1)}km</span> : null}
              {data.summary.first_time && data.summary.last_time ? (
                <span>{data.summary.first_time} - {data.summary.last_time}</span>
              ) : null}
            </div>

            <div className="location-map-options">
              <div className="map-style-switch" aria-label="지도 스타일">
                {(Object.entries(MAP_TILE_STYLES) as [MapTileStyle, (typeof MAP_TILE_STYLES)[MapTileStyle]][]).map(
                  ([styleId, style]) => (
                    <button
                      key={styleId}
                      type="button"
                      data-active={tileStyle === styleId ? "true" : "false"}
                      onClick={() => setTileStyle(styleId)}
                    >
                      {style.label}
                    </button>
                  )
                )}
              </div>
              <label>
                <input type="checkbox" checked={showRoute} onChange={(event) => setShowRoute(event.target.checked)} />
                이동 경로
              </label>
              <label>
                <input type="checkbox" checked={showPlaces} onChange={(event) => setShowPlaces(event.target.checked)} />
                Timeline 위치
              </label>
              <label>
                <input type="checkbox" checked={showPhotos} onChange={(event) => setShowPhotos(event.target.checked)} />
                사진 위치
              </label>
            </div>
            {hiddenPhotoCount > 0 ? (
              <p className="location-map-performance-note">
                사진 위치가 많아 지도 성능을 위해 가까운 위치끼리 묶고, 일부 사진 {hiddenPhotoCount.toLocaleString()}장은 요약에서만 표시합니다.
              </p>
            ) : data.photo_points.length > MAP_PHOTO_PREVIEW_LIMIT ? (
              <p className="location-map-performance-note">
                사진이 많은 날이라 썸네일은 일부만 먼저 불러오고, 나머지는 가벼운 핀으로 표시합니다.
              </p>
            ) : null}

            {activeTileConfig.isFallback ? (
              <p className="location-map-token-note">
                Jawg 지도 토큰이 설정되지 않아 임시 기본 타일로 표시 중입니다. `.env`에 VITE_JAWG_ACCESS_TOKEN을
                추가하면 Jawg Sunny/Dark가 적용됩니다.
              </p>
            ) : null}

            {data.timeline_points.length === 0 && data.photo_points.length === 0 ? (
              <p className="location-map-empty">지도에 표시할 위치 정보가 없습니다.</p>
            ) : null}

            <div ref={mapElementRef} className="location-map-canvas" />

            {data.warnings.length > 0 ? (
              <div className="location-map-warnings">
                {data.warnings.map((warning) => (
                  <span key={warning}>{warning}</span>
                ))}
              </div>
            ) : null}
          </>
        ) : null}
      </section>
    </div>,
    document.body
  );
}

function getMapPhotoClusters(photos: MapPhotoPoint[]): MapPhotoCluster[] {
  const clusters = new Map<string, MapPhotoCluster>();

  photos.forEach((photo) => {
    const key = `${photo.latitude.toFixed(MAP_PHOTO_CLUSTER_PRECISION)},${photo.longitude.toFixed(MAP_PHOTO_CLUSTER_PRECISION)}`;
    const existing = clusters.get(key);

    if (existing) {
      existing.photos.push(photo);
      return;
    }

    clusters.set(key, {
      latitude: photo.latitude,
      longitude: photo.longitude,
      photos: [photo]
    });
  });

  return [...clusters.values()];
}

function PhotoDataPreview({
  item,
  className,
  showPlaceholderLabel = true,
  onOpen
}: {
  item: ArchiveItem;
  className: string;
  showPlaceholderLabel?: boolean;
  onOpen?: () => void;
}) {
  const previewRef = useRef<HTMLDivElement | null>(null);
  const [isVisible, setIsVisible] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [previewUrl, setPreviewUrl] = useState(() => previewUrlCache.get(item.source_path) ?? "");

  useEffect(() => {
    setHasError(false);
    setPreviewUrl(previewUrlCache.get(item.source_path) ?? "");
    setIsVisible(false);
  }, [item.source_path]);

  useEffect(() => {
    const node = previewRef.current;
    if (!node || item.kind !== "photo") return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setIsVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "360px" }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [item.kind, item.source_path]);

  useEffect(() => {
    let isMounted = true;
    if (item.kind !== "photo" || !isVisible || previewUrl || hasError) return;

    invoke<string>("get_image_data_url", { path: item.source_path })
      .then((url) => {
        if (!isMounted) return;
        rememberPreviewUrl(item.source_path, url);
        setPreviewUrl(url);
      })
      .catch(() => {
        if (!isMounted) return;
        setHasError(true);
      });

    return () => {
      isMounted = false;
    };
  }, [hasError, isVisible, item.kind, item.source_path, previewUrl]);

  if (hasError) {
    if (onOpen) {
      return (
        <button className={`${className} broken-preview`} type="button" onClick={onOpen}>
          이미지 열기
        </button>
      );
    }

    return <div className={`${className} broken-preview`} />;
  }

  const image = previewUrl ? (
    <img src={previewUrl} alt={item.name} loading="lazy" decoding="async" onError={() => setHasError(true)} />
  ) : showPlaceholderLabel ? (
    <span>이미지 불러오는 중</span>
  ) : (
    <span aria-hidden="true" />
  );

  return (
    <div className={className} ref={previewRef}>
      {previewUrl && onOpen ? (
        <button type="button" onClick={onOpen}>
          {image}
        </button>
      ) : (
        image
      )}
    </div>
  );
}

function MediaPreview({ item }: { item: ArchiveItem }) {
  if (item.kind === "photo") {
    return (
      <PhotoDataPreview
        item={item}
        className="media-preview photo-preview"
        onOpen={() => openOriginal(item)}
      />
    );
  }

  if (item.kind === "video") {
    return (
      <button className="media-preview video-preview" type="button" onClick={() => openOriginal(item)}>
        <i className="video-play-mark">▶</i>
        <small>영상 열기</small>
      </button>
    );
  }

  return null;
}

function hasVisualPreview(item: ArchiveItem) {
  return item.kind === "photo" || item.kind === "video";
}

function applyArchiveFilter(items: ArchiveItem[], filter: ArchiveFilter) {
  const range = getFilterDateRange(filter);
  const searchPathSet = new Set(filter.searchItemPaths);
  const detailTargetSet = new Set(filter.detailTargets.length > 0 ? filter.detailTargets : filter.detailTarget ? [filter.detailTarget] : []);

  return items.filter((item) => {
    if (filter.kind !== "all" && item.kind !== filter.kind) return false;
    if (detailTargetSet.size > 0 && !detailTargetSet.has(getFilterDetailTargetKey(item))) return false;
    if (filter.searchQuery && !searchPathSet.has(item.path)) return false;
    if (item.date === "unknown") return !range.start && !range.end;
    if (range.start && item.date < range.start) return false;
    if (range.end && item.date > range.end) return false;
    return true;
  });
}

function buildFilterDetailTargetOptions(items: ArchiveItem[]): FilterDetailTargetOption[] {
  const groups = new Map<string, FilterDetailTargetOption>();

  items.forEach((item) => {
    const target = getFilterDetailTarget(item);
    if (!target) return;

    const existing = groups.get(target.key);
    if (existing) {
      groups.set(target.key, { ...existing, count: existing.count + 1 });
    } else {
      groups.set(target.key, { ...target, count: 1 });
    }
  });

  return [...groups.values()].sort((left, right) => {
    if (left.platform !== right.platform) return left.platform === "kakao" ? -1 : 1;
    if (right.count !== left.count) return right.count - left.count;
    return left.label.localeCompare(right.label, "ko");
  });
}

function getAvailableFilterDetailTargets(kind: ArchiveKind | "all", options: FilterDetailTargetOption[]) {
  if (kind !== "all" && kind !== "chat") return [];
  return options;
}

function getFilterDetailTargetKey(item: ArchiveItem) {
  return getFilterDetailTarget(item)?.key ?? "";
}

function getFilterDetailTarget(item: ArchiveItem): Omit<FilterDetailTargetOption, "count"> | null {
  if (item.kind !== "chat") return null;

  if (isKakaoTalkRecord(item)) {
    const label = extractKakaoTalkRoomName(item) || cleanSourceName(getSourceFileName(item)) || "카카오톡 대화";
    return {
      key: `kakao:${normalizeFilterDetailTargetLabel(label)}`,
      label,
      platform: "kakao"
    };
  }

  const label = extractDiscordChatName(item) || cleanSourceName(getSourceFileName(item)) || "Discord 대화";
  return {
    key: `discord:${normalizeFilterDetailTargetLabel(label)}`,
    label: looksLikeDiscordRoomName(label) ? label : `${label}님과의 대화`,
    platform: "discord"
  };
}

function normalizeFilterDetailTargetLabel(value: string) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function summarizeActiveFilter(filter: ArchiveFilter, target: FilterDetailTargetOption | undefined, itemCount: number) {
  const parts = [
    filter.kind !== "all" ? KIND_LABEL[filter.kind] : null,
    target ? `${target.platform === "kakao" ? "카카오톡" : "디스코드"} · ${target.label}` : null,
    filter.searchQuery ? `"${filter.searchQuery}"` : null
  ].filter(Boolean);

  return `${parts.length > 0 ? parts.join(" · ") : "전체 기록"} · 총 ${itemCount.toLocaleString()}개의 기록이 표시됩니다.`;
}

function summarizeFilterPreset(preset: FilterPreset, detailTargetOptions: FilterDetailTargetOption[]) {
  const filter = normalizeArchiveFilter(preset.filter);
  const parts: string[] = [];

  if (filter.kind !== "all") {
    parts.push(KIND_LABEL[filter.kind] ?? filter.kind);
  }

  const detailTargetKeys = filter.detailTargets.length > 0
    ? filter.detailTargets
    : filter.detailTarget
      ? [filter.detailTarget]
      : [];

  if (detailTargetKeys.length > 0) {
    const labels = detailTargetKeys
      .map((key) => detailTargetOptions.find((option) => option.key === key)?.label)
      .filter((label): label is string => Boolean(label));
    const targetSummary = labels.length > 0 ? labels.slice(0, 2).join(", ") : `대상 ${detailTargetKeys.length}개`;
    parts.push(detailTargetKeys.length > 2 ? `${targetSummary} 외 ${detailTargetKeys.length - 2}개` : targetSummary);
  }

  const searchText = preset.searchQuery || filter.searchQuery;
  if (searchText.trim()) {
    parts.push(`검색어: ${searchText.trim()}`);
  }

  const dateLabel = getActiveDateFilterLabel(filter);
  if (dateLabel) {
    parts.push(dateLabel.replace(/^날짜:\s*/, ""));
  }

  return parts.length > 0 ? parts.join(" · ") : "전체 기록";
}

function buildActiveConditionChips(
  filter: ArchiveFilter,
  detailTargetOptions: FilterDetailTargetOption[],
  quickSearchQuery: string
): ActiveConditionChip[] {
  const chips: ActiveConditionChip[] = [];

  if (filter.kind !== "all") {
    chips.push({
      id: "kind",
      label: `종류: ${KIND_LABEL[filter.kind]}`,
      type: "kind"
    });
  }

  const detailTargetKeys = filter.detailTargets.length > 0
    ? filter.detailTargets
    : filter.detailTarget
      ? [filter.detailTarget]
      : [];

  detailTargetKeys.forEach((targetKey) => {
    const target = detailTargetOptions.find((option) => option.key === targetKey);
    if (!target) return;

    chips.push({
      id: `target-${target.key}`,
      label: `${target.platform === "kakao" ? "카카오톡" : "디스코드"}: ${target.label}`,
      type: "target",
      targetKey: target.key
    });
  });

  const dateLabel = getActiveDateFilterLabel(filter);
  if (dateLabel) {
    chips.push({
      id: "date",
      label: dateLabel,
      type: "date"
    });
  }

  if (filter.searchQuery.trim()) {
    chips.push({
      id: "filter-search",
      label: `필터 검색: ${filter.searchQuery.trim()}`,
      type: "filter-search"
    });
  }

  if (quickSearchQuery.trim().length >= 2) {
    chips.push({
      id: "quick-search",
      label: `기억 검색: ${quickSearchQuery.trim()}`,
      type: "quick-search"
    });
  }

  return chips;
}

function getActiveDateFilterLabel(filter: ArchiveFilter) {
  if (filter.dateMode === "this-year") return "날짜: 올해";
  if (filter.dateMode === "recent-year") return "날짜: 최근 1년";
  if (filter.dateMode === "year" && filter.year) return `날짜: ${filter.year}년`;
  if (filter.dateMode === "month" && filter.month) return `날짜: ${filter.month}`;
  if (filter.dateMode === "custom" && (filter.startDate || filter.endDate)) {
    return `날짜: ${filter.startDate || "처음"} ~ ${filter.endDate || "현재"}`;
  }
  return "";
}

function getTodayMemories(items: ArchiveItem[]) {
  const today = new Date();
  const monthDay = `${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const currentYear = String(today.getFullYear());

  return items
    .filter((item) => item.date !== "unknown" && item.date.slice(5) === monthDay && !item.date.startsWith(currentYear))
    .sort((left, right) => right.date.localeCompare(left.date));
}

function groupTodayMemoriesByYearsAgo(items: ArchiveItem[]) {
  const groups = new Map<string, ArchiveItem[]>();

  items.forEach((item) => {
    const yearsAgo = getYearsAgo(item.date);
    if (yearsAgo <= 0) return;
    const key = String(yearsAgo);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  });

  return [...groups.entries()]
    .map(([key, groupItems]) => ({
      key,
      yearsAgo: Number(key),
      label: `${Number(key).toLocaleString()}년 전`,
      date: groupItems[0]?.date ?? "",
      items: groupItems.sort((left, right) => left.kind.localeCompare(right.kind))
    }))
    .sort((left, right) => left.yearsAgo - right.yearsAgo);
}

function summarizeTodayMemoryItems(items: ArchiveItem[]) {
  const counts = new Map<ArchiveKind, number>();

  items.forEach((item) => {
    counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
  });

  const parts = [...counts.entries()]
    .sort((left, right) => right[1] - left[1])
    .slice(0, 3)
    .map(([kind, count]) => `${KIND_LABEL[kind]} ${count.toLocaleString()}개`);

  if (parts.length === 0) return "기록 없음";
  const extraCount = counts.size - parts.length;
  return extraCount > 0 ? `${parts.join(", ")} 외 ${extraCount}종` : parts.join(", ");
}

function buildLifeStats(items: ArchiveItem[], events: LifeEvent[], profile: LifeProfile | null): LifeStatsCard[] {
  const datedItems = items.filter((item) => isFullDate(item.date));
  const cards: LifeStatsCard[] = [];

  pushDateStat(cards, "brightest-day", "가장 밝게 빛난 날", datedItems, null, "기록", "gold");
  pushDateStat(cards, "photo-day", "사진이 가장 많이 남은 날", datedItems, "photo", "사진", "green");
  pushDateStat(cards, "video-day", "영상이 가장 많이 남은 날", datedItems, "video", "영상", "blue");
  pushDateStat(cards, "chat-day", "대화가 가장 오래 머문 날", datedItems, "chat", "채팅", "pink");
  pushDateStat(cards, "location-day", "이동 흔적이 가장 많았던 날", datedItems, "location", "위치", "blue");
  pushDateStat(cards, "calendar-day", "일정이 가장 많이 겹친 날", datedItems, "calendar", "일정", "muted");
  pushDateStat(cards, "music-day", "음악 기록이 가장 많았던 날", datedItems, "music", "음악", "pink");
  pushYearStat(cards, "brightest-year", "가장 기록이 많았던 해", datedItems, null, "기록", "gold");
  pushMonthStat(cards, "photo-month", "사진이 가장 많이 남은 달", datedItems, "photo", "사진", "green");

  const quietYear = getQuietestYear(datedItems, profile);
  if (quietYear) {
    cards.push({
      id: "quiet-year",
      title: "가장 조용했던 해",
      value: `${quietYear.year}년`,
      note:
        quietYear.count === 0
          ? "남겨진 기록은 없지만, 시간은 분명 지나왔습니다."
          : `남겨진 기록 ${quietYear.count.toLocaleString()}개`,
      target: { type: "year", value: quietYear.year },
      tone: "muted"
    });
  }

  const eventYear = getTopEventYear(events);
  if (eventYear) {
    cards.push({
      id: "event-year",
      title: "중요한 일이 많이 표시된 해",
      value: `${eventYear.key}년`,
      note: `중요한 날 ${eventYear.count.toLocaleString()}개`,
      target: { type: "year", value: eventYear.key },
      tone: "blue"
    });
  }

  return cards;
}

function pushDateStat(
  cards: LifeStatsCard[],
  id: string,
  title: string,
  items: ArchiveItem[],
  kind: ArchiveKind | null,
  unit: string,
  tone: LifeStatsCard["tone"]
) {
  const targetItems = kind ? items.filter((item) => item.kind === kind) : items;
  const top = getTopCountGroup(targetItems, (item) => item.date);
  if (!top) return;

  cards.push({
    id,
    title,
    value: formatKoreanDate(top.key),
    note: `${unit} ${top.count.toLocaleString()}개가 이 날에 머물렀습니다.`,
    target: { type: "date", value: top.key },
    tone
  });
}

function pushYearStat(
  cards: LifeStatsCard[],
  id: string,
  title: string,
  items: ArchiveItem[],
  kind: ArchiveKind | null,
  unit: string,
  tone: LifeStatsCard["tone"]
) {
  const targetItems = kind ? items.filter((item) => item.kind === kind) : items;
  const top = getTopCountGroup(targetItems, (item) => item.date.slice(0, 4));
  if (!top) return;

  cards.push({
    id,
    title,
    value: `${top.key}년`,
    note: `${unit} ${top.count.toLocaleString()}개가 가장 밝게 모였습니다.`,
    target: { type: "year", value: top.key },
    tone
  });
}

function pushMonthStat(
  cards: LifeStatsCard[],
  id: string,
  title: string,
  items: ArchiveItem[],
  kind: ArchiveKind | null,
  unit: string,
  tone: LifeStatsCard["tone"]
) {
  const targetItems = kind ? items.filter((item) => item.kind === kind) : items;
  const top = getTopCountGroup(targetItems, (item) => item.date.slice(0, 7));
  if (!top) return;

  cards.push({
    id,
    title,
    value: `${top.key.slice(0, 4)}년 ${Number(top.key.slice(5, 7))}월`,
    note: `${unit} ${top.count.toLocaleString()}개가 이 달에 남았습니다.`,
    target: { type: "month", value: top.key },
    tone
  });
}

function getTopCountGroup<T>(items: T[], getKey: (item: T) => string) {
  const groups = new Map<string, number>();
  items.forEach((item) => {
    const key = getKey(item);
    groups.set(key, (groups.get(key) ?? 0) + 1);
  });

  return [...groups.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((left, right) => right.count - left.count || left.key.localeCompare(right.key))[0] ?? null;
}

function getQuietestYear(items: ArchiveItem[], profile: LifeProfile | null) {
  const currentYear = new Date().getFullYear();
  const birthYear = profile?.birthDate ? Number(profile.birthDate.slice(0, 4)) : currentYear;
  if (!Number.isFinite(birthYear) || birthYear > currentYear) return null;

  const counts = new Map<string, number>();
  items.forEach((item) => {
    const year = item.date.slice(0, 4);
    counts.set(year, (counts.get(year) ?? 0) + 1);
  });

  return Array.from({ length: currentYear - birthYear + 1 }, (_, index) => {
    const year = String(birthYear + index);
    return { year, count: counts.get(year) ?? 0 };
  }).sort((left, right) => left.count - right.count || left.year.localeCompare(right.year))[0] ?? null;
}

function getTopEventYear(events: LifeEvent[]) {
  return getTopCountGroup(
    events.filter((event) => isFullDate(event.date)),
    (event) => event.date.slice(0, 4)
  );
}

function buildImportFreshness(items: ArchiveItem[], directImports: DirectImportRecord[]): ImportFreshnessItem[] {
  const definitions: Array<{
    id: string;
    label: string;
    format: SupportedFileFormat | "calendar" | "unknown" | null;
    match: (item: ArchiveItem) => boolean;
  }> = [
    { id: "photo", label: "사진", format: getSupportedFormatById("photo"), match: (item) => item.kind === "photo" },
    { id: "video", label: "영상", format: getSupportedFormatById("video"), match: (item) => item.kind === "video" },
    { id: "music", label: "음악", format: getSupportedFormatById("music"), match: (item) => item.kind === "music" },
    {
      id: "pdf-diary",
      label: "PDF 일기",
      format: getSupportedFormatById("pdf-diary"),
      match: (item) => item.kind === "diary" && getFileExtensionKey(item) === "pdf"
    },
    {
      id: "text-diary",
      label: "TXT/JSON 일기",
      format: getSupportedFormatById("text-diary"),
      match: (item) => item.kind === "diary" && getFileExtensionKey(item) !== "pdf"
    },
    {
      id: "kakaotalk-chat",
      label: "카카오톡 채팅",
      format: getSupportedFormatById("kakaotalk-chat"),
      match: (item) => item.kind === "chat" && isKakaoTalkRecord(item)
    },
    {
      id: "discord-chat",
      label: "디스코드 채팅",
      format: getSupportedFormatById("discord-chat"),
      match: (item) => item.kind === "chat" && !isKakaoTalkRecord(item)
    },
    { id: "calendar", label: "캘린더", format: "calendar", match: (item) => item.kind === "calendar" },
    { id: "google-timeline", label: "Google Timeline", format: getSupportedFormatById("google-timeline"), match: (item) => item.kind === "location" },
    {
      id: "direct",
      label: "직접 추가한 파일",
      format: null,
      match: (item) =>
        directImports
          .filter((record) => record.sourceType === "direct_add")
          .some((record) => doesImportRecordCoverItem(record, item))
    },
    { id: "unknown", label: "미확인 파일", format: "unknown", match: (item) => item.kind === "unknown" }
  ];

  return definitions.map((definition) => {
    const matchedItems = items.filter(definition.match);
    const datedItems = matchedItems.filter((item) => isFullDate(item.date)).sort((left, right) => left.date.localeCompare(right.date));
    const importRecords = definition.id === "direct"
      ? directImports.filter((record) => record.sourceType === "direct_add")
      : directImports;
    const relatedImports = importRecords
      .filter((record) => {
        if (record.formatId === definition.id) return true;
        return matchedItems.some((item) => doesImportRecordCoverItem(record, item));
      })
      .sort((left, right) => right.addedAt.localeCompare(left.addedAt));

    return {
      id: definition.id,
      label: definition.label,
      count: matchedItems.length,
      oldest: datedItems[0]?.date ?? null,
      latest: datedItems[datedItems.length - 1]?.date ?? null,
      lastImportedAt: relatedImports[0]?.addedAt ?? getLatestModifiedDateTime(matchedItems),
      lastSource: relatedImports[0]?.sourcePaths[0] ?? getLatestSourcePath(matchedItems),
      recentAddedCount: relatedImports[0]?.addedCount ?? 0,
      unknownCount: matchedItems.filter((item) => item.date === "unknown").length,
      format: definition.format
    };
  });
}

function getSupportedFormatById(id: string) {
  return SUPPORTED_FILE_FORMATS.find((format) => format.id === id) ?? null;
}

function getRecordDateRange(items: ArchiveItem[]) {
  const dates = items
    .map((item) => item.date)
    .filter((date) => date && date !== "unknown")
    .sort();

  return {
    oldest: dates[0] ?? null,
    latest: dates[dates.length - 1] ?? null
  };
}

function doesImportRecordCoverItem(record: DirectImportRecord, item: ArchiveItem) {
  if (record.itemPaths.includes(item.path) || record.sourcePaths.includes(item.source_path)) {
    return true;
  }

  const itemSource = item.source_path || item.path;
  return record.sourcePaths.some((sourcePath) => {
    if (!sourcePath) return false;
    return record.mode === "directory"
      ? isPathInsideFolder(itemSource, sourcePath)
      : normalizeArchivePath(sourcePath) === normalizeArchivePath(itemSource);
  });
}

function getLatestSourcePath(items: ArchiveItem[]) {
  const sortedItems = [...items].sort((left, right) => right.modified_ms - left.modified_ms);
  return sortedItems[0]?.source_path ?? null;
}

function getLatestModifiedDateTime(items: ArchiveItem[]) {
  const latestModifiedMs = items.reduce(
    (latest, item) => (Number.isFinite(item.modified_ms) && item.modified_ms > latest ? item.modified_ms : latest),
    0
  );
  return latestModifiedMs > 0 ? new Date(latestModifiedMs).toISOString() : null;
}

function getYearsAgo(date: string) {
  const year = Number(date.slice(0, 4));
  const diff = new Date().getFullYear() - year;
  return Number.isFinite(diff) ? diff : 0;
}

function getUnknownFileGroups(items: ArchiveItem[]) {
  const groups = new Map<string, ArchiveItem[]>();

  items.forEach((item) => {
    const key = getFileExtensionKey(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  });

  return [...groups.entries()]
    .map(([key, groupItems]) => ({
      key,
      label: getFileExtensionLabel(key),
      items: groupItems.sort((left, right) => left.name.localeCompare(right.name))
    }))
    .sort((left, right) => {
      if (left.key === "other") return 1;
      if (right.key === "other") return -1;
      return right.items.length - left.items.length || left.label.localeCompare(right.label);
    });
}

function getFileExtensionKey(item: ArchiveItem) {
  const name = item.name || item.source_path;
  const extension = name.split(".").pop()?.trim().toLowerCase();

  if (!extension || extension === name.toLowerCase()) return "other";
  return extension;
}

function getFileExtensionLabel(extension: string) {
  return extension === "other" ? "기타" : extension.toUpperCase();
}

function getUniqueSourceItems(items: ArchiveItem[]) {
  const seen = new Set<string>();
  const uniqueItems: ArchiveItem[] = [];

  items.forEach((item) => {
    if (seen.has(item.source_path)) return;
    seen.add(item.source_path);
    uniqueItems.push(item);
  });

  return uniqueItems;
}

function getUniqueSourcePaths(items: ArchiveItem[]) {
  return [...new Set(items.map((item) => item.source_path).filter(Boolean))];
}

function mergeMapRequestItems(dayItems: ArchiveItem[], locationSourceItems: ArchiveItem[]) {
  const merged = new Map<string, ArchiveItem>();

  [...dayItems, ...locationSourceItems].forEach((item) => {
    const key =
      item.kind === "location" ? `location::${normalizeArchivePath(item.source_path || item.path)}` : item.path;
    if (!merged.has(key)) {
      merged.set(key, item);
    }
  });

  return [...merged.values()];
}

function getDuplicateGroups(items: ArchiveItem[]): DuplicateGroup[] {
  const groups = new Map<string, ArchiveItem[]>();

  getUniqueSourceItems(items).forEach((item) => {
    if (item.size === 0) return;
    const key = getArchiveContentSignature(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  });

  return [...groups.entries()]
    .map(([key, groupItems]) => ({
      key,
      name: groupItems[0]?.name ?? "unknown",
      size: groupItems[0]?.size ?? 0,
      items: groupItems
    }))
    .filter((group) => new Set(group.items.map((item) => item.source_path)).size > 1)
    .sort((left, right) => right.items.length - left.items.length);
}

function summarizeRemovedBatch(batch: RemovedRecordBatch) {
  const sourceCount = getUniqueSourcePaths(batch.items).length;
  const date = batch.items.find((item) => item.date !== "unknown")?.date ?? "날짜 미확인";
  const kindSummary = getKindSummary(batch.items)
    .slice(0, 2)
    .map(({ kind, count }) => `${KIND_LABEL[kind]} ${count.toLocaleString()}개`)
    .join(" · ");

  return `${date} · 파일 ${sourceCount.toLocaleString()}개 · ${kindSummary || "기록"}`;
}

function getAllTags(tags: RecordTagMap) {
  return [...new Set(Object.values(tags).flat().filter(Boolean))].sort((left, right) => left.localeCompare(right));
}

function getRecordKey(item: ArchiveItem) {
  return [
    normalizeArchivePath(item.source_path || item.path),
    item.kind,
    item.date,
    item.page ?? "",
    item.name,
    item.size ?? 0
  ].join("::");
}

function getFilterDateRange(filter: ArchiveFilter) {
  const currentYear = new Date().getFullYear();

  if (filter.dateMode === "this-year") {
    return { start: `${currentYear}-01-01`, end: `${currentYear}-12-31` };
  }

  if (filter.dateMode === "recent-year") {
    const end = new Date();
    const start = new Date(end);
    start.setFullYear(start.getFullYear() - 1);
    return { start: toDateInputValue(start), end: toDateInputValue(end) };
  }

  if (filter.dateMode === "year" && /^\d{4}$/.test(filter.year)) {
    return { start: `${filter.year}-01-01`, end: `${filter.year}-12-31` };
  }

  if (filter.dateMode === "month" && /^\d{4}-\d{2}$/.test(filter.month)) {
    const [year, month] = filter.month.split("-").map(Number);
    const lastDay = new Date(year, month, 0).getDate();
    return { start: `${filter.month}-01`, end: `${filter.month}-${String(lastDay).padStart(2, "0")}` };
  }

  if (filter.dateMode === "custom") {
    return { start: filter.startDate, end: filter.endDate };
  }

  return { start: "", end: "" };
}

function toDateInputValue(date: Date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")
  ].join("-");
}

function toMonthInputValue(date: Date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0")
  ].join("-");
}

function isArchiveItemVisibleToday(item: ArchiveItem, todayDate: string) {
  return item.date === "unknown" || isDateVisibleToday(item.date, todayDate);
}

function isDateVisibleToday(date: string, todayDate: string) {
  if (isFullDate(date)) return date <= todayDate;
  if (/^\d{4}-\d{2}$/.test(date)) return date <= todayDate.slice(0, 7);
  if (/^\d{4}$/.test(date)) return date <= todayDate.slice(0, 4);
  return true;
}

function getActiveFilterCount(filter: ArchiveFilter) {
  return Number(filter.kind !== "all")
    + filter.detailTargets.length
    + Number(Boolean(filter.detailTarget && filter.detailTargets.length === 0))
    + Number(filter.dateMode !== "all")
    + Number(Boolean(filter.searchQuery));
}

function loadLifeProfile(): LifeProfile | null {
  try {
    const rawProfile = window.localStorage.getItem(LIFE_PROFILE_STORAGE_KEY);
    if (!rawProfile) return null;

    const parsed = JSON.parse(rawProfile) as LifeProfile;
    if (!parsed.name || !parsed.birthDate) return null;

    return parsed;
  } catch {
    return null;
  }
}

function saveLifeProfile(profile: LifeProfile) {
  window.localStorage.setItem(LIFE_PROFILE_STORAGE_KEY, JSON.stringify(profile));
}

function loadLifeEvents(): LifeEvent[] {
  try {
    const rawEvents = window.localStorage.getItem(LIFE_EVENTS_STORAGE_KEY);
    if (!rawEvents) return [];

    const parsed = JSON.parse(rawEvents) as LifeEvent[];
    return Array.isArray(parsed)
      ? parsed
          .filter((event) => event.id && isFullDate(event.date) && event.title)
          .map((event) => ({
            ...event,
            scope: event.scope ?? "major",
            categoryId:
              typeof event.categoryId === "string" && event.categoryId.trim()
                ? event.categoryId.trim()
                : DEFAULT_BOOKMARK_CATEGORY_ID
          }))
      : [];
  } catch {
    return [];
  }
}

function saveLifeEvents(events: LifeEvent[]) {
  window.localStorage.setItem(LIFE_EVENTS_STORAGE_KEY, JSON.stringify(events));
}

function loadBookmarkCategories(): BookmarkCategory[] {
  return normalizeBookmarkCategories(loadJsonArray<BookmarkCategory>(LIFE_EVENT_CATEGORIES_STORAGE_KEY));
}

function saveBookmarkCategories(categories: BookmarkCategory[]) {
  window.localStorage.setItem(LIFE_EVENT_CATEGORIES_STORAGE_KEY, JSON.stringify(normalizeBookmarkCategories(categories)));
}

function normalizeLifeEvents(events: LifeEvent[], categories: BookmarkCategory[]) {
  return events
    .filter((event) => event.id && isFullDate(event.date) && event.title)
    .map((event) => ({
      ...event,
      scope: event.scope ?? "major",
      categoryId: normalizeBookmarkCategoryId(event.categoryId, categories)
    }));
}

function normalizeBookmarkCategories(categories?: BookmarkCategory[]) {
  const now = new Date().toISOString();
  const merged = new Map<string, BookmarkCategory>();

  DEFAULT_BOOKMARK_CATEGORIES.forEach((category) => {
    merged.set(category.id, category);
  });

  (categories ?? []).forEach((category) => {
    const id = typeof category.id === "string" && category.id.trim() ? category.id.trim() : "";
    const name = typeof category.name === "string" && category.name.trim() ? category.name.trim() : "";
    if (!id || !name) return;
    const defaultCategory = DEFAULT_BOOKMARK_CATEGORIES.find((candidate) => candidate.id === id);

    merged.set(id, {
      id,
      name,
      color: normalizeEventColor(category.color),
      isDefault: Boolean(defaultCategory),
      createdAt: category.createdAt || now,
      updatedAt: category.updatedAt || now
    });
  });

  return [...merged.values()];
}

function normalizeBookmarkCategoryId(categoryId: string | undefined, categories: BookmarkCategory[]) {
  return categories.some((category) => category.id === categoryId) ? categoryId : DEFAULT_BOOKMARK_CATEGORY_ID;
}

function getBookmarkCategory(event: LifeEvent, categories: BookmarkCategory[]) {
  return categories.find((category) => category.id === normalizeBookmarkCategoryId(event.categoryId, categories))
    ?? categories.find((category) => category.id === DEFAULT_BOOKMARK_CATEGORY_ID)
    ?? DEFAULT_BOOKMARK_CATEGORIES[DEFAULT_BOOKMARK_CATEGORIES.length - 1];
}

function normalizeEventColor(color?: string) {
  return /^#[0-9a-f]{6}$/i.test(color ?? "") ? color as string : "#a8a89d";
}

function loadAppSettings(): AppSettings {
  try {
    const rawSettings = window.localStorage.getItem(LIFE_SETTINGS_STORAGE_KEY);
    if (!rawSettings) return { ...DEFAULT_SETTINGS, motionLevel: getPreferredMotionLevel() };

    const parsed = JSON.parse(rawSettings) as Partial<AppSettings>;
    return normalizeAppSettings(parsed);
  } catch {
    return { ...DEFAULT_SETTINGS, motionLevel: getPreferredMotionLevel() };
  }
}

function normalizeAppSettings(settings?: Partial<AppSettings>): AppSettings {
  const diaryPatterns = settings?.diaryPatterns;
  const legacySettings = settings as Partial<AppSettings> & { reduceMotion?: boolean };
  const motionLevel = isMotionLevel(settings?.motionLevel)
    ? settings.motionLevel
    : legacySettings?.reduceMotion
      ? "reduced"
      : getPreferredMotionLevel();
  const mergedSettings = { ...DEFAULT_SETTINGS, ...(settings ?? {}) };

  return {
    ...mergedSettings,
    soundEnabled: Boolean(mergedSettings.soundEnabled),
    soundVolume: clampVolume(mergedSettings.soundVolume),
    ambientEnabled: Boolean(mergedSettings.ambientEnabled),
    ambientVolume: clampVolume(mergedSettings.ambientVolume),
    introSoundEnabled: Boolean(mergedSettings.introSoundEnabled),
    hoverSoundEnabled: Boolean(mergedSettings.hoverSoundEnabled),
    showIntroOnLaunch: Boolean(mergedSettings.showIntroOnLaunch),
    motionLevel,
    lifeMapMilestonesEnabled: Boolean(mergedSettings.lifeMapMilestonesEnabled),
    lifeMapRangeEnabled: Boolean(mergedSettings.lifeMapRangeEnabled),
    lifeMapRangeTargetAge: normalizeLifeMapRangeTargetAge(mergedSettings.lifeMapRangeTargetAge),
    freshnessHintMutedIds: normalizeStringArray(mergedSettings.freshnessHintMutedIds),
    keyboardShortcuts: normalizeKeyboardShortcuts(mergedSettings.keyboardShortcuts),
    privacyModeEnabled: Boolean(mergedSettings.privacyModeEnabled),
    diaryPatterns: Array.isArray(diaryPatterns) && diaryPatterns.length > 0
      ? diaryPatterns
      : DEFAULT_DIARY_PATTERNS
  };
}

function normalizeLifeMapRangeTargetAge(value: unknown) {
  const parsedAge = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsedAge)) return DEFAULT_SETTINGS.lifeMapRangeTargetAge;
  return Math.min(150, Math.max(1, Math.round(parsedAge)));
}

function normalizeStringArray(value: unknown) {
  return Array.isArray(value)
    ? [...new Set(value.filter((item): item is string => typeof item === "string" && item.trim().length > 0))]
    : [];
}

function isMotionLevel(value: unknown): value is MotionLevel {
  return value === "full" || value === "reduced" || value === "off";
}

function getPreferredMotionLevel(): MotionLevel {
  if (typeof window === "undefined" || !window.matchMedia) return DEFAULT_SETTINGS.motionLevel;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "reduced" : DEFAULT_SETTINGS.motionLevel;
}

function sanitizeSettingsForBackup(settings: AppSettings): AppSettings {
  return settings;
}

function saveAppSettings(settings: AppSettings) {
  window.localStorage.setItem(LIFE_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
}

function loadArchiveFilter(): ArchiveFilter {
  try {
    const rawFilter = window.localStorage.getItem(LIFE_FILTER_STORAGE_KEY);
    if (!rawFilter) return EMPTY_FILTER;
    return normalizeArchiveFilter(JSON.parse(rawFilter));
  } catch {
    return EMPTY_FILTER;
  }
}

function saveArchiveFilter(filter: ArchiveFilter) {
  window.localStorage.setItem(LIFE_FILTER_STORAGE_KEY, JSON.stringify(normalizeArchiveFilter(filter)));
}

function loadFilterPresets(): FilterPreset[] {
  return normalizeFilterPresets(loadJsonArray<FilterPreset>(LIFE_FILTER_PRESETS_STORAGE_KEY));
}

function saveFilterPresets(presets: FilterPreset[]) {
  window.localStorage.setItem(LIFE_FILTER_PRESETS_STORAGE_KEY, JSON.stringify(normalizeFilterPresets(presets).slice(0, 30)));
}

function normalizeFilterPresets(value: unknown): FilterPreset[] {
  if (!Array.isArray(value)) return [];

  const seenIds = new Set<string>();

  return value
    .map((item) => {
      const source = item && typeof item === "object" ? item as Partial<FilterPreset> : {};
      const name = typeof source.name === "string" ? source.name.trim() : "";
      if (!name) return null;

      const id = typeof source.id === "string" && source.id.trim() ? source.id : createFilterPresetId();
      if (seenIds.has(id)) return null;
      seenIds.add(id);

      const filter = normalizeArchiveFilter(source.filter);
      const searchQuery = typeof source.searchQuery === "string" ? source.searchQuery : filter.searchQuery;
      const createdAt = typeof source.createdAt === "string" ? source.createdAt : new Date().toISOString();
      const updatedAt = typeof source.updatedAt === "string" ? source.updatedAt : createdAt;

      return {
        id,
        name,
        filter,
        searchQuery,
        createdAt,
        updatedAt
      };
    })
    .filter((preset): preset is FilterPreset => Boolean(preset))
    .slice(0, 30);
}

function createFilterPresetId() {
  return `filter-preset-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeArchiveFilter(value: unknown): ArchiveFilter {
  const source = value && typeof value === "object" ? value as Partial<ArchiveFilter> : {};
  const detailTargets = Array.isArray(source.detailTargets)
    ? source.detailTargets.filter((target): target is string => typeof target === "string" && target.trim().length > 0)
    : typeof source.detailTarget === "string" && source.detailTarget.trim()
      ? [source.detailTarget]
      : [];

  return {
    kind: isArchiveKindOrAll(source.kind) ? source.kind : "all",
    detailTarget: typeof source.detailTarget === "string" ? source.detailTarget : "",
    detailTargets: [...new Set(detailTargets)],
    dateMode: isDateFilterMode(source.dateMode) ? source.dateMode : "all",
    year: typeof source.year === "string" ? source.year : "",
    month: typeof source.month === "string" ? source.month : "",
    startDate: typeof source.startDate === "string" ? source.startDate : "",
    endDate: typeof source.endDate === "string" ? source.endDate : "",
    searchQuery: typeof source.searchQuery === "string" ? source.searchQuery : "",
    searchItemPaths: Array.isArray(source.searchItemPaths)
      ? source.searchItemPaths.filter((path): path is string => typeof path === "string")
      : []
  };
}

function isDateFilterMode(value: unknown): value is DateFilterMode {
  return value === "all" || value === "this-year" || value === "recent-year" || value === "year" || value === "month" || value === "custom";
}

function isArchiveKindOrAll(value: unknown): value is ArchiveKind | "all" {
  return value === "all" || value === "photo" || value === "video" || value === "diary" || value === "chat" || value === "text" || value === "music" || value === "calendar" || value === "location" || value === "other" || value === "unknown";
}

function isShortcutInputTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  const tagName = target.tagName.toLowerCase();
  return (
    target.isContentEditable ||
    tagName === "input" ||
    tagName === "textarea" ||
    tagName === "select" ||
    target.closest("[contenteditable='true']") !== null
  );
}

function isShortcutMatch(event: globalThis.KeyboardEvent, shortcut: string) {
  return normalizeShortcutKey(event.key) === normalizeShortcutKey(shortcut);
}

function normalizeShortcutKey(value: string) {
  if (!value) return "";
  const aliases: Record<string, string> = {
    Esc: "Escape",
    Spacebar: " ",
    Space: " ",
    Left: "ArrowLeft",
    Right: "ArrowRight",
    Up: "ArrowUp",
    Down: "ArrowDown"
  };
  return aliases[value] ?? value;
}

function formatShortcutKey(value: string) {
  const normalized = normalizeShortcutKey(value);
  const labels: Record<string, string> = {
    ArrowLeft: "←",
    ArrowRight: "→",
    ArrowUp: "↑",
    ArrowDown: "↓",
    Backspace: "Backspace",
    Escape: "Esc",
    Enter: "Enter",
    Tab: "Tab",
    " ": "Space"
  };
  return labels[normalized] ?? normalized.toUpperCase();
}

function normalizeKeyboardShortcuts(value: unknown): KeyboardShortcuts {
  const source = value && typeof value === "object" ? (value as Partial<KeyboardShortcuts>) : {};
  const normalized = { ...DEFAULT_SETTINGS.keyboardShortcuts };

  KEYBOARD_SHORTCUT_ORDER.forEach((action) => {
    const key = source[action];
    if (typeof key === "string" && key.trim()) {
      normalized[action] = normalizeShortcutKey(key.trim());
    }
  });

  return normalized;
}

function hasDuplicateShortcut(shortcuts: KeyboardShortcuts, action: KeyboardShortcutAction, nextKey: string) {
  const normalizedKey = normalizeShortcutKey(nextKey);
  return KEYBOARD_SHORTCUT_ORDER.some(
    (otherAction) => otherAction !== action && normalizeShortcutKey(shortcuts[otherAction]) === normalizedKey
  );
}

function parseDiaryPatternText(value: string) {
  return [
    ...new Set(
      value
        .split(/\r?\n|,/)
        .map((pattern) => pattern.trim())
        .filter(Boolean)
    )
  ];
}

type IcsParsedEvent = {
  values: Record<string, string>;
  params: Record<string, Record<string, string>>;
};

function parseIcsCalendarItems(text: string, sourcePath: string): ArchiveItem[] {
  const lines = unfoldIcsLines(text);
  const events: IcsParsedEvent[] = [];
  let currentEvent: IcsParsedEvent | null = null;

  lines.forEach((line) => {
    const parsedLine = parseIcsLine(line);
    if (!parsedLine) return;

    if (parsedLine.name === "BEGIN" && parsedLine.value.toUpperCase() === "VEVENT") {
      currentEvent = { values: {}, params: {} };
      return;
    }

    if (parsedLine.name === "END" && parsedLine.value.toUpperCase() === "VEVENT") {
      if (currentEvent) events.push(currentEvent);
      currentEvent = null;
      return;
    }

    if (!currentEvent) return;

    const existingValue = currentEvent.values[parsedLine.name];
    currentEvent.values[parsedLine.name] = existingValue
      ? `${existingValue}\n${parsedLine.value}`
      : parsedLine.value;
    currentEvent.params[parsedLine.name] = parsedLine.params;
  });

  const modifiedMs = Date.now();
  const items = events
    .map((event, index) => calendarItemFromIcsEvent(event, sourcePath, text.length, modifiedMs, index))
    .filter((item): item is ArchiveItem => Boolean(item));

  return dedupeArchiveItems(items);
}

function unfoldIcsLines(text: string) {
  const lines: string[] = [];

  text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").forEach((line) => {
    if (/^[ \t]/.test(line) && lines.length > 0) {
      lines[lines.length - 1] += line.slice(1);
    } else {
      lines.push(line);
    }
  });

  return lines;
}

function parseIcsLine(line: string) {
  const separatorIndex = line.indexOf(":");
  if (separatorIndex < 0) return null;

  const head = line.slice(0, separatorIndex);
  const value = line.slice(separatorIndex + 1);
  const [rawName, ...rawParams] = head.split(";");
  const params: Record<string, string> = {};

  rawParams.forEach((param) => {
    const [key, paramValue = ""] = param.split("=");
    if (key) params[key.toUpperCase()] = paramValue;
  });

  return {
    name: rawName.toUpperCase(),
    params,
    value
  };
}

function calendarItemFromIcsEvent(
  event: IcsParsedEvent,
  sourcePath: string,
  size: number,
  modifiedMs: number,
  index: number
): ArchiveItem | null {
  const startValue = event.values.DTSTART;
  const date = parseIcsDate(startValue);
  if (!date) return null;

  const title = unescapeIcsText(event.values.SUMMARY || "캘린더 일정").trim() || "캘린더 일정";
  const description = unescapeIcsText(event.values.DESCRIPTION || "").trim();
  const location = unescapeIcsText(event.values.LOCATION || "").trim();
  const timeText = formatIcsTimeRange(startValue, event.values.DTEND);
  const uid = event.values.UID || `${date}-${index}`;
  const excerpt = [timeText, location ? `장소: ${location}` : "", description]
    .filter(Boolean)
    .join("\n");

  return {
    name: title,
    path: `${sourcePath}#calendar-${date}-${sanitizeRecordId(uid)}-${index}`,
    source_path: sourcePath,
    kind: "calendar",
    date,
    size,
    modified_ms: modifiedMs,
    page: null,
    excerpt: excerpt || null
  };
}

function parseIcsDate(value = "") {
  const match = value.match(/(\d{4})(\d{2})(\d{2})/);
  if (!match) return null;

  return `${match[1]}-${match[2]}-${match[3]}`;
}

function formatIcsTimeRange(startValue = "", endValue = "") {
  const startTime = parseIcsTime(startValue);
  const endTime = parseIcsTime(endValue);

  if (!startTime && !endTime) return "하루 종일";
  if (startTime && endTime) return `${startTime} - ${endTime}`;
  return startTime ?? endTime ?? "";
}

function parseIcsTime(value = "") {
  const match = value.match(/T(\d{2})(\d{2})/);
  if (!match) return null;

  return `${match[1]}:${match[2]}`;
}

function unescapeIcsText(value: string) {
  return value
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\");
}

function sanitizeRecordId(value: string) {
  return value.replace(/[^a-z0-9가-힣_-]+/gi, "-").slice(0, 80) || "event";
}

function searchIndexedArchiveItems(query: string, archiveItems: ArchiveItem[]) {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (normalizedQuery.length < 2) return [];

  const hits: ArchiveSearchHit[] = [];

  for (const item of archiveItems) {
    const fields = getIndexedSearchFields(item);
    const matchedField = fields.find((field) => field.value.toLocaleLowerCase().includes(normalizedQuery));

    if (!matchedField) continue;

    hits.push({
      item_path: item.path,
      source_path: item.source_path,
      matched_in: matchedField.label,
      snippet: makeSearchSnippet(matchedField.value, normalizedQuery)
    });

    if (hits.length >= 240) break;
  }

  return hits;
}

function getIndexedSearchFields(item: ArchiveItem) {
  const extension = getFileExtensionKey(item);
  return [
    { label: "파일명", value: item.name },
    { label: "원본 파일명", value: getSourceFileName(item) },
    { label: "날짜", value: item.date },
    { label: "확장자", value: extension },
    { label: "타입", value: `${item.kind} ${KIND_LABEL[item.kind]}` },
    { label: "요약", value: item.excerpt ?? "" },
    { label: "경로", value: item.source_path }
  ].filter((field) => field.value);
}

function makeSearchSnippet(value: string, normalizedQuery: string) {
  const normalizedValue = value.toLocaleLowerCase();
  const matchIndex = normalizedValue.indexOf(normalizedQuery);
  if (matchIndex < 0) return value.slice(0, 120);

  const start = Math.max(0, matchIndex - 36);
  const end = Math.min(value.length, matchIndex + normalizedQuery.length + 76);
  const prefix = start > 0 ? "..." : "";
  const suffix = end < value.length ? "..." : "";
  return `${prefix}${value.slice(start, end)}${suffix}`;
}

function groupSearchHitsByDate(
  hits: ArchiveSearchHit[],
  itemByPath: Map<string, ArchiveItem>
): ArchiveSearchDateGroup[] {
  const groups = new Map<string, ArchiveSearchDateGroup>();

  hits.forEach((hit) => {
    const item = itemByPath.get(hit.item_path);
    if (!item) return;

    const date = item.date || "unknown";
    const group = groups.get(date) ?? { date, hits: [], items: [] };
    group.hits.push(hit);
    if (!group.items.some((groupItem) => groupItem.path === item.path)) {
      group.items.push(item);
    }
    groups.set(date, group);
  });

  return [...groups.values()].sort((left, right) => {
    if (left.date === "unknown") return 1;
    if (right.date === "unknown") return -1;
    return right.date.localeCompare(left.date);
  });
}

function searchLifeEvents(query: string, events: LifeEvent[], categories: BookmarkCategory[]) {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (normalizedQuery.length < 2) return [];

  const hits: LifeEventSearchHit[] = [];
  for (const event of events) {
    const category = getBookmarkCategory(event, categories);
    const fields = [
      { label: "북마크 제목", value: event.title },
      { label: "북마크 메모", value: event.description },
      { label: "북마크 유형", value: category.name },
      { label: "날짜", value: event.date }
    ].filter((field) => field.value);
    const matchedField = fields.find((field) => field.value.toLocaleLowerCase().includes(normalizedQuery));
    if (!matchedField) continue;

    hits.push({
      event_id: event.id,
      date: event.date,
      title: event.title,
      matched_in: matchedField.label,
      snippet: makeSearchSnippet(matchedField.value, normalizedQuery)
    });
  }

  return hits.slice(0, 120);
}

function groupQuickSearchResultsByDate(
  hits: ArchiveSearchHit[],
  eventHits: LifeEventSearchHit[],
  itemByPath: Map<string, ArchiveItem>
): QuickSearchDateGroup[] {
  const groups = new Map<string, QuickSearchDateGroup>();

  hits.forEach((hit) => {
    const item = itemByPath.get(hit.item_path);
    if (!item || item.date === "unknown") return;

    const group = groups.get(item.date) ?? { date: item.date, hits: [], eventHits: [], items: [] };
    group.hits.push(hit);
    if (!group.items.some((groupItem) => groupItem.path === item.path)) {
      group.items.push(item);
    }
    groups.set(item.date, group);
  });

  eventHits.forEach((hit) => {
    if (!isFullDate(hit.date)) return;
    const group = groups.get(hit.date) ?? { date: hit.date, hits: [], eventHits: [], items: [] };
    group.eventHits.push(hit);
    groups.set(hit.date, group);
  });

  return [...groups.values()].sort((left, right) => right.date.localeCompare(left.date));
}

function summarizeQuickSearchGroup(group: QuickSearchDateGroup) {
  const counts = new Map<string, number>();
  group.items.forEach((item) => counts.set(KIND_LABEL[item.kind], (counts.get(KIND_LABEL[item.kind]) ?? 0) + 1));
  if (group.eventHits.length > 0) counts.set("중요한 날", group.eventHits.length);

  const parts = [...counts.entries()]
    .sort((left, right) => right[1] - left[1])
    .slice(0, 3)
    .map(([label, count]) => `${label} ${count.toLocaleString()}개`);

  return parts.length > 0 ? parts.join(" · ") : "기록이 머문 날짜";
}

function getQuickSearchSnippet(group: QuickSearchDateGroup) {
  const hit = group.hits[0];
  if (hit) return `${hit.matched_in}: ${hit.snippet}`;
  const eventHit = group.eventHits[0];
  if (eventHit) return `${eventHit.matched_in}: ${eventHit.snippet}`;
  return "";
}

function getPointSearchState(point: TimelinePoint, searchDates: Set<string>, isSearchActive: boolean) {
  if (!isSearchActive) return "idle";
  const hasMatch = [...searchDates].some((date) => {
    if (point.id.length === 4) return date.startsWith(point.id);
    if (point.id.length === 7) return date.startsWith(point.id);
    return date === point.id;
  });

  return hasMatch ? "match" : "dim";
}

function loadScanLog(): ScanLogEntry[] {
  return loadJsonArray<ScanLogEntry>(LIFE_SCAN_LOG_STORAGE_KEY);
}

function saveScanLog(log: ScanLogEntry[]) {
  window.localStorage.setItem(LIFE_SCAN_LOG_STORAGE_KEY, JSON.stringify(log.slice(0, 500)));
}

function loadRecordTags(): RecordTagMap {
  return loadJsonMap<string[]>(LIFE_RECORD_TAGS_STORAGE_KEY);
}

function saveRecordTags(tags: RecordTagMap) {
  window.localStorage.setItem(LIFE_RECORD_TAGS_STORAGE_KEY, JSON.stringify(tags));
}

function loadRemovedRecords(): RemovedRecordBatch[] {
  return normalizeRemovedRecords(loadJsonArray<RemovedRecordBatch>(LIFE_REMOVED_RECORDS_STORAGE_KEY));
}

function saveRemovedRecords(records: RemovedRecordBatch[]) {
  window.localStorage.setItem(LIFE_REMOVED_RECORDS_STORAGE_KEY, JSON.stringify(normalizeRemovedRecords(records).slice(0, 60)));
}

function normalizeRemovedRecords(records: RemovedRecordBatch[]) {
  return records
    .filter((batch) => batch.id && batch.removedAt && Array.isArray(batch.items) && batch.items.length > 0)
    .map((batch) => ({
      id: batch.id,
      removedAt: batch.removedAt,
      items: dedupeArchiveItems(batch.items)
    }));
}

function loadDirectImports(): DirectImportRecord[] {
  return normalizeDirectImports(loadJsonArray<DirectImportRecord>(LIFE_DIRECT_IMPORTS_STORAGE_KEY));
}

function saveDirectImports(records: DirectImportRecord[]) {
  window.localStorage.setItem(LIFE_DIRECT_IMPORTS_STORAGE_KEY, JSON.stringify(normalizeDirectImports(records).slice(0, 80)));
}

function loadLifeMapMilestones(): LifeMapMilestoneConfig[] {
  return normalizeLifeMapMilestones(loadJsonArray<LifeMapMilestoneConfig>(LIFE_MAP_MILESTONES_STORAGE_KEY));
}

function saveLifeMapMilestones(milestones: LifeMapMilestoneConfig[]) {
  window.localStorage.setItem(LIFE_MAP_MILESTONES_STORAGE_KEY, JSON.stringify(normalizeLifeMapMilestones(milestones)));
}

function normalizeLifeMapMilestones(milestones?: LifeMapMilestoneConfig[]) {
  const now = new Date().toISOString();
  const byId = new Map<string, LifeMapMilestoneConfig>();

  DEFAULT_LIFE_MAP_MILESTONES.forEach((milestone) => {
    byId.set(milestone.id, { ...milestone });
  });

  (milestones ?? []).forEach((milestone) => {
    if (!milestone || typeof milestone.id !== "string" || !milestone.id.trim()) return;
    const defaultMilestone = DEFAULT_LIFE_MAP_MILESTONES.find((candidate) => candidate.id === milestone.id);
    const type = isLifeMapMilestoneBasis(milestone.type) ? milestone.type : defaultMilestone?.type ?? "age";
    const value = typeof milestone.value === "string" && milestone.value.trim()
      ? normalizeLifeMapMilestoneValue(type, milestone.value)
      : defaultMilestone?.value ?? "";
    const name = typeof milestone.name === "string" && milestone.name.trim()
      ? milestone.name.trim()
      : defaultMilestone?.name ?? "생애 이정표";
    const kind = isLifeMapMilestoneKind(milestone.kind) ? milestone.kind : defaultMilestone?.kind ?? "custom";
    const isDefault = Boolean(defaultMilestone);

    byId.set(milestone.id.trim(), {
      id: milestone.id.trim(),
      name,
      type,
      value,
      kind,
      isDefault,
      isVisible: typeof milestone.isVisible === "boolean" ? milestone.isVisible : true,
      createdAt: milestone.createdAt || defaultMilestone?.createdAt || now,
      updatedAt: milestone.updatedAt || now
    });
  });

  return [...byId.values()].sort((left, right) => {
    if (left.isDefault !== right.isDefault) return left.isDefault ? -1 : 1;
    return left.createdAt.localeCompare(right.createdAt);
  });
}

function restoreDefaultLifeMapMilestones(milestones: LifeMapMilestoneConfig[]) {
  const customMilestones = normalizeLifeMapMilestones(milestones).filter((milestone) => !milestone.isDefault);
  return normalizeLifeMapMilestones([...DEFAULT_LIFE_MAP_MILESTONES, ...customMilestones]);
}

function isLifeMapMilestoneBasis(value: unknown): value is LifeMapMilestoneBasis {
  return value === "age" || value === "date" || value === "year";
}

function isLifeMapMilestoneKind(value: unknown): value is LifeMapMilestoneKind {
  return value === "age" || value === "school" || value === "adult" || value === "custom";
}

function normalizeDirectImports(records: DirectImportRecord[]): DirectImportRecord[] {
  return records
    .filter((record) => record.id && record.addedAt && Array.isArray(record.sourcePaths))
    .map((record) => {
      const mode: DirectImportRecord["mode"] =
        record.mode === "directory" || record.mode === "calendar" ? record.mode : "file";

      return {
        id: record.id,
        addedAt: record.addedAt,
        title: record.title || "직접 추가한 기록",
        sourceType: normalizeDirectImportSourceType(record.sourceType),
        formatId: record.formatId || "unknown",
        mode,
        sourcePaths: [...new Set(record.sourcePaths.filter(Boolean))],
        itemPaths: [...new Set((record.itemPaths ?? []).filter(Boolean))],
        itemCount: Math.max(0, Number(record.itemCount) || 0),
        addedCount: Math.max(0, Number(record.addedCount) || 0),
        skippedCount: Math.max(0, Number(record.skippedCount) || 0),
        errorCount: Math.max(0, Number(record.errorCount) || 0)
      };
    });
}

function normalizeDirectImportSourceType(sourceType: DirectImportRecord["sourceType"]): DirectImportRecord["sourceType"] {
  if (sourceType === "calendar_ics" || sourceType === "folder_scan") return sourceType;
  return "direct_add";
}

function createDirectImportRecord({
  id,
  title,
  formatId,
  sourceType,
  mode,
  sourcePaths,
  items,
  addedCount,
  skippedCount,
  errorCount
}: {
  id?: string;
  title: string;
  formatId: string;
  sourceType: DirectImportRecord["sourceType"];
  mode: DirectImportRecord["mode"];
  sourcePaths: string[];
  items: ArchiveItem[];
  addedCount: number;
  skippedCount: number;
  errorCount: number;
}): DirectImportRecord {
  return {
    id: id ?? createDirectImportId(),
    addedAt: new Date().toISOString(),
    title,
    sourceType,
    formatId,
    mode,
    sourcePaths: [...new Set(sourcePaths.filter(Boolean))],
    itemPaths: [...new Set(items.map((item) => item.path).filter(Boolean))],
    itemCount: items.length,
    addedCount,
    skippedCount,
    errorCount
  };
}

function createDirectImportId() {
  return `direct-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function createPendingImportFileReports(paths: string[]): DirectImportFileReport[] {
  return paths.map((path) => ({
    path,
    status: "pending",
    addedCount: 0,
    skippedCount: 0,
    errorCount: 0,
    message: "처리 대기 중"
  }));
}

function buildDirectImportFileReports(
  sourcePaths: string[],
  previousItems: ArchiveItem[],
  scannedItems: ArchiveItem[],
  scanLog: ScanLogEntry[],
  mode: "file" | "directory",
  importedItems: ArchiveItem[] = []
): DirectImportFileReport[] {
  const previousItemPaths = new Set(previousItems.map((item) => item.path));
  const previousSourcePaths = new Set(previousItems.map((item) => normalizeArchivePath(item.source_path || item.path)));
  const importedRecordKeys = new Set(importedItems.map(getRecordKey));

  return sourcePaths.map((sourcePath) => {
    const matchedItems = scannedItems.filter((item) => doesImportedPathCoverItem(sourcePath, item, mode));
    const matchedLogs = scanLog.filter((entry) => doesScanLogBelongToPath(entry, sourcePath, mode));
    const addedCount = matchedItems.filter((item) => importedRecordKeys.has(getRecordKey(item))).length;
    const skippedCount = matchedItems.filter((item) => previousItemPaths.has(item.path) || !importedRecordKeys.has(getRecordKey(item))).length;
    const errorCount = matchedLogs.filter((entry) => entry.status === "failed").length;
    const unknownCount = matchedLogs.filter((entry) => entry.status === "unknown").length;
    const hasOnlyUnknownItems = matchedItems.length > 0 && matchedItems.every((item) => item.kind === "unknown");
    const wasAlreadyImported = previousSourcePaths.has(normalizeArchivePath(sourcePath));
    const firstIssue = matchedLogs.find((entry) => entry.status === "failed" || entry.status === "unknown");

    if (hasOnlyUnknownItems || unknownCount > 0) {
      return {
        path: sourcePath,
        status: "unknown",
        addedCount,
        skippedCount,
        errorCount: 0,
        message: firstIssue?.reason || "지원 형식으로 확정하지 못했습니다."
      } satisfies DirectImportFileReport;
    }

    if (addedCount > 0) {
      return {
        path: sourcePath,
        status: "added",
        addedCount,
        skippedCount,
        errorCount,
        message: unknownCount > 0 ? `미확인 ${unknownCount.toLocaleString()}개 포함` : "새 기록을 추가했습니다."
      } satisfies DirectImportFileReport;
    }

    if (errorCount > 0) {
      return {
        path: sourcePath,
        status: "failed",
        addedCount: 0,
        skippedCount,
        errorCount,
        message: firstIssue?.reason || "가져오기 중 오류가 발생했습니다."
      } satisfies DirectImportFileReport;
    }

    return {
      path: sourcePath,
      status: "skipped",
      addedCount: 0,
      skippedCount: Math.max(skippedCount, wasAlreadyImported ? 1 : 0),
      errorCount: 0,
      message: matchedItems.length > 0 || wasAlreadyImported ? "이미 추가된 기록입니다." : "추가할 기록을 찾지 못했습니다."
    } satisfies DirectImportFileReport;
  });
}

function doesImportedPathCoverItem(sourcePath: string, item: ArchiveItem, mode: "file" | "directory") {
  const itemSource = item.source_path || item.path;
  return mode === "directory"
    ? isPathInsideFolder(itemSource, sourcePath)
    : normalizeArchivePath(sourcePath) === normalizeArchivePath(itemSource);
}

function doesScanLogBelongToPath(entry: ScanLogEntry, sourcePath: string, mode: "file" | "directory") {
  if (!entry.path) return false;
  return mode === "directory"
    ? isPathInsideFolder(entry.path, sourcePath)
    : normalizeArchivePath(entry.path) === normalizeArchivePath(sourcePath);
}

function clearLocalLifeData() {
  [
    LIFE_PROFILE_STORAGE_KEY,
    LIFE_EVENTS_STORAGE_KEY,
    LIFE_EVENT_CATEGORIES_STORAGE_KEY,
    LIFE_SETTINGS_STORAGE_KEY,
    LIFE_SCAN_LOG_STORAGE_KEY,
    LIFE_RECORD_TAGS_STORAGE_KEY,
    LIFE_REMOVED_RECORDS_STORAGE_KEY,
    LIFE_DIRECT_IMPORTS_STORAGE_KEY,
    LIFE_MAP_MILESTONES_STORAGE_KEY,
    LIFE_FILTER_STORAGE_KEY,
    LIFE_FILTER_PRESETS_STORAGE_KEY
  ].forEach((key) => window.localStorage.removeItem(key));
}

function loadJsonArray<T>(key: string): T[] {
  try {
    const rawValue = window.localStorage.getItem(key);
    if (!rawValue) return [];
    const parsed = JSON.parse(rawValue);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function loadJsonMap<T>(key: string): Record<string, T> {
  try {
    const rawValue = window.localStorage.getItem(key);
    if (!rawValue) return {};
    const parsed = JSON.parse(rawValue);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, T>) : {};
  } catch {
    return {};
  }
}

function createLifeEventId() {
  return `event-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function getEventsForPoint(point: TimelinePoint, events: LifeEvent[]) {
  if (point.isUnknown) return [];
  if (isFullDate(point.id)) return events.filter((event) => event.date === point.id);
  if (/^\d{4}-\d{2}$/.test(point.id)) return events.filter((event) => event.date.startsWith(point.id));
  if (/^\d{4}$/.test(point.id)) {
    return events.filter((event) => event.scope !== "minor" && event.date.startsWith(point.id));
  }
  return [];
}

function isFullDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function formatKoreanDate(date: string) {
  const [year, month, day] = date.split("-");
  if (!year || !month || !day) return date;

  return `${year}년 ${Number(month)}월 ${Number(day)}일`;
}

function formatDateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;

  return `${toDateInputValue(date)} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function getPendingDiarySources(items: ArchiveItem[]) {
  return [
    ...new Set(
      items
        .filter((item) => item.kind === "diary" && item.excerpt === DIARY_PENDING_EXCERPT)
        .map((item) => item.source_path)
    )
  ];
}

function replaceDiarySourceItems(currentItems: ArchiveItem[], sourcePath: string, analyzedItems: ArchiveItem[]) {
  if (analyzedItems.length === 0) return currentItems;

  return [
    ...currentItems.filter((item) => !(item.kind === "diary" && item.source_path === sourcePath)),
    ...analyzedItems
  ].sort((left, right) => right.date.localeCompare(left.date) || left.name.localeCompare(right.name));
}

function mergeArchiveItems(currentItems: ArchiveItem[], incomingItems: ArchiveItem[]) {
  return dedupeArchiveItems([...currentItems, ...incomingItems]).sort(
    (left, right) => right.date.localeCompare(left.date) || left.name.localeCompare(right.name)
  );
}

function dedupeArchiveItems(archiveItems: ArchiveItem[]) {
  const sourceGroups = new Map<string, ArchiveItem[]>();

  archiveItems.forEach((item) => {
    const sourceKey = normalizeArchivePath(item.source_path || item.path);
    sourceGroups.set(sourceKey, [...(sourceGroups.get(sourceKey) ?? []), item]);
  });

  const seenSourcePaths = new Set<string>();
  const seenContentSignatures = new Set<string>();
  const seenRecordContentSignatures = new Set<string>();
  const merged = new Map<string, ArchiveItem>();

  sourceGroups.forEach((groupItems, sourceKey) => {
    const representative = groupItems[0];
    if (!representative) return;

    const contentSignature = getArchiveContentSignature(representative);

    if (seenSourcePaths.has(sourceKey) || seenContentSignatures.has(contentSignature)) {
      return;
    }

    seenSourcePaths.add(sourceKey);
    seenContentSignatures.add(contentSignature);

    const sourceRecords = new Map<string, ArchiveItem>();

    groupItems.forEach((item) => {
      sourceRecords.set(getArchiveRecordSignature(item), item);
    });

    sourceRecords.forEach((item) => {
      const recordContentSignature = getArchiveRecordContentSignature(item);
      if (recordContentSignature && seenRecordContentSignatures.has(recordContentSignature)) {
        return;
      }

      if (recordContentSignature) {
        seenRecordContentSignatures.add(recordContentSignature);
      }

      merged.set(item.path, item);
    });
  });

  return [...merged.values()].sort((left, right) => right.date.localeCompare(left.date) || left.name.localeCompare(right.name));
}

function getArchiveContentSignature(item: ArchiveItem) {
  return `${getSourceFileName(item).toLowerCase()}::${item.size}::${item.modified_ms}`;
}

function getArchiveRecordSignature(item: ArchiveItem) {
  if (item.kind === "calendar") {
    return `${item.kind}::${item.date}::${normalizeRecordText(item.name)}::${normalizeRecordText(item.excerpt ?? "")}`;
  }

  return `${item.kind}::${item.date}::${item.page ?? ""}`;
}

function getArchiveRecordContentSignature(item: ArchiveItem) {
  if (!isFullDate(item.date)) return "";

  if (item.kind === "diary" || item.kind === "text") {
    const excerpt = normalizeRecordText(item.excerpt ?? "");
    if (
      !excerpt ||
      excerpt === normalizeRecordText(DIARY_PENDING_EXCERPT) ||
      excerpt === normalizeRecordText("Monthly diary day placeholder.")
    ) {
      return "";
    }
    return `${item.kind}::${item.date}::${excerpt}`;
  }

  if (item.kind === "chat") {
    const title = normalizeRecordText(getRecordTitle(item));
    const excerpt = normalizeRecordText(item.excerpt ?? "");
    if (!title && !excerpt) return "";
    return `${item.kind}::${item.date}::${title}::${excerpt}`;
  }

  if (item.kind === "calendar") {
    const title = normalizeRecordText(item.name);
    const excerpt = normalizeRecordText(item.excerpt ?? "");
    if (!title && !excerpt) return "";
    return `${item.kind}::${item.date}::${title}::${excerpt}`;
  }

  return "";
}

function normalizeRecordText(value: string) {
  return value
    .toLocaleLowerCase()
    .replace(/첨부 이미지 \d+개/g, "")
    .replace(/[·|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function getSourceFileName(item: ArchiveItem) {
  const cleanPath = (item.source_path || item.path).split("#")[0] ?? item.name;
  return cleanPath.split(/[\\/]/).pop() || item.name || cleanPath;
}

function normalizeArchivePath(path: string) {
  return path.split("#")[0].replace(/\\/g, "/").toLowerCase();
}

async function persistArchiveState(folders: string[], archiveItems: ArchiveItem[]) {
  try {
    const dedupedItems = dedupeArchiveItems(archiveItems);
    await invoke("save_archive_state", {
      state: {
        folders,
        items: dedupedItems
      } satisfies ArchiveState
    });
  } catch {
    // The app can still work for this session even if the local state file fails to save.
  }
}

async function openOriginal(item: ArchiveItem) {
  const path = getOriginalPathForAction(item);
  if (!path) {
    window.alert("원본 파일 경로를 찾을 수 없습니다.");
    return;
  }

  await invoke("open_path", { path });
}

async function revealOriginal(item: ArchiveItem) {
  const path = getOriginalPathForAction(item);

  if (!path) {
    window.alert("원본 파일 경로를 찾을 수 없습니다.");
    return;
  }

  try {
    await invoke("reveal_path", { path });
  } catch (error) {
    window.alert(error instanceof Error ? error.message : String(error));
  }
}

function getOriginalPathForAction(item: ArchiveItem) {
  const candidates = [item.source_path, item.path?.split("#")[0] ?? ""];

  return candidates
    .map((path) => path?.trim())
    .find((path) => Boolean(path && path !== "unknown")) ?? "";
}

function rememberPreviewUrl(path: string, url: string) {
  if (previewUrlCache.has(path)) {
    previewUrlCache.delete(path);
  }

  previewUrlCache.set(path, url);

  while (previewUrlCache.size > PREVIEW_URL_CACHE_LIMIT) {
    const oldestKey = previewUrlCache.keys().next().value;
    if (!oldestKey) break;
    previewUrlCache.delete(oldestKey);
  }
}

type SoundOptions = {
  cooldownMs?: number;
  maxConcurrent?: number;
  restart?: boolean;
  onPlayStarted?: () => void;
  onPlayBlocked?: (error: unknown) => void;
};

function playSound(path: string, volume = 0.3, options: SoundOptions = {}) {
  return playRawSound(path, volume, options);
}

function playConfiguredSound(settings: AppSettings, path: string, volume = 1, options: SoundOptions = {}) {
  if (!settings.soundEnabled) return null;
  if (path === SOUND_PATHS.hoverGlow && !settings.hoverSoundEnabled) return null;
  return playRawSound(path, settings.soundVolume * volume, options);
}

function playRawSound(path: string, volume = 0.3, options: SoundOptions = {}) {
  const now = Date.now();
  const cooldownMs = options.cooldownMs ?? 80;
  const lastPlayedAt = soundCooldowns.get(path) ?? 0;
  if (!options.restart && now - lastPlayedAt < cooldownMs) return null;

  if (options.maxConcurrent) {
    const activeCount = activeSoundCounts.get(path) ?? 0;
    if (activeCount >= options.maxConcurrent) return null;
    activeSoundCounts.set(path, activeCount + 1);
  }

  soundCooldowns.set(path, now);

  const audio = new Audio(path);
  audio.preload = "auto";
  audio.volume = clampVolume(volume);
  if (options.maxConcurrent) {
    const releaseActiveSound = () => {
      const activeCount = activeSoundCounts.get(path) ?? 1;
      if (activeCount <= 1) {
        activeSoundCounts.delete(path);
        return;
      }
      activeSoundCounts.set(path, activeCount - 1);
    };
    audio.addEventListener("ended", releaseActiveSound, { once: true });
    audio.addEventListener("error", releaseActiveSound, { once: true });
  }
  audio.play().then(() => {
    options.onPlayStarted?.();
  }).catch((error) => {
    if (options.maxConcurrent) {
      const activeCount = activeSoundCounts.get(path) ?? 1;
      if (activeCount <= 1) {
        activeSoundCounts.delete(path);
      } else {
        activeSoundCounts.set(path, activeCount - 1);
      }
    }
    options.onPlayBlocked?.(error);
    // Some webviews block autoplay until the first user gesture. The app should stay quiet, not fail.
  });
  return audio;
}

function stopAudioElement(audio: HTMLAudioElement | null) {
  if (!audio) return;
  try {
    audio.pause();
    audio.currentTime = 0;
  } catch {
    // Audio cleanup should never block the archive UI.
  }
}

function fadeOutAudioElement(audio: HTMLAudioElement | null, durationMs = 1200) {
  if (!audio) return;

  const fadingAudio = audio;
  const startVolume = audio.volume;
  if (startVolume <= 0 || audio.paused) {
    stopAudioElement(audio);
    return;
  }

  const startedAt = performance.now();

  function tick(now: number) {
    const progress = Math.min(1, (now - startedAt) / durationMs);
    fadingAudio.volume = startVolume * (1 - progress);

    if (progress < 1 && !fadingAudio.paused) {
      window.requestAnimationFrame(tick);
      return;
    }

    stopAudioElement(fadingAudio);
    fadingAudio.volume = startVolume;
  }

  window.requestAnimationFrame(tick);
}

function clampVolume(value: number) {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

function buildPoints(items: ArchiveItem[], mode: TimelineMode, birthDate?: string, anchorDates: string[] = []): TimelinePoint[] {
  const buckets = new Map<string, ArchiveItem[]>();
  const birthBucketId = birthDate ? getBucketId(birthDate, mode) : null;

  items.forEach((item) => {
    const id = getBucketId(item.date, mode);
    buckets.set(id, [...(buckets.get(id) ?? []), item]);
  });

  anchorDates.forEach((date) => {
    if (!isFullDate(date)) return;
    const id = getBucketId(date, mode);
    if (!buckets.has(id)) buckets.set(id, []);
  });

  if (birthBucketId && !buckets.has(birthBucketId)) {
    buckets.set(birthBucketId, []);
  }

  if (mode === "year" && birthDate) {
    const birthYear = Number(birthDate.slice(0, 4));
    const currentYear = new Date().getFullYear();

    if (Number.isFinite(birthYear)) {
      for (let year = birthYear; year <= currentYear; year += 1) {
        const id = String(year);
        if (!buckets.has(id)) buckets.set(id, []);
      }
    }
  }

  const sorted = [...buckets.entries()].sort(([left], [right]) => left.localeCompare(right));
  const bucketDensityWeights = sorted.map(([, bucketItems]) => getArchiveDensityWeight(bucketItems));
  const maxBucketDensityWeight = Math.max(0, ...bucketDensityWeights);

  return sorted.map(([id, bucketItems], index) => {
    const isBirth = id === birthBucketId;
    const densityWeight = bucketDensityWeights[index] ?? 0;

    return {
      id,
      label: getPointLabel(id, mode),
      sublabel: isBirth ? "태어난 날" : getPointSublabel(id, mode),
      count: bucketItems.length,
      densityWeight,
      items: bucketItems,
      position: getPointPosition(index, sorted.length, mode, isBirth),
      side: index % 2 === 0 ? "up" : "down",
      stemHeight: getStemHeight(densityWeight, maxBucketDensityWeight, isBirth),
      heatLevel: getHeatLevel(densityWeight, maxBucketDensityWeight),
      hasDiary: bucketItems.some((item) => item.kind === "diary"),
      kinds: getKindsInItems(bucketItems),
      isBirth
    };
  });
}

function buildUnknownPoint(items: ArchiveItem[]): TimelinePoint | null {
  if (items.length === 0) return null;
  const densityWeight = getArchiveDensityWeight(items);

  return {
    id: "unknown",
    label: "미확인",
    sublabel: "날짜 미확인",
    count: items.length,
    densityWeight,
    items,
    position: 99,
    side: "up",
    stemHeight: getStemHeight(densityWeight, densityWeight),
    heatLevel: getHeatLevel(densityWeight, densityWeight),
    hasDiary: items.some((item) => item.kind === "diary"),
    kinds: getKindsInItems(items),
    isUnknown: true
  };
}

function buildDatePoint(date: string, items: ArchiveItem[], birthDate?: string): TimelinePoint {
  const isBirth = birthDate === date;
  const densityWeight = getArchiveDensityWeight(items);

  return {
    id: date,
    label: getPointLabel(date, "day"),
    sublabel: isBirth ? "태어난 날" : getPointSublabel(date, "day"),
    count: items.length,
    densityWeight,
    items,
    position: 50,
    side: "up",
    stemHeight: getStemHeight(densityWeight, densityWeight, isBirth),
    heatLevel: getHeatLevel(densityWeight, densityWeight),
    hasDiary: items.some((item) => item.kind === "diary"),
    kinds: getKindsInItems(items),
    isBirth
  };
}

function getArchiveDensityWeight(items: ArchiveItem[]) {
  return items.reduce((total, item) => total + getArchiveItemDensityWeight(item), 0);
}

function getArchiveItemDensityWeight(item: ArchiveItem) {
  if (item.kind === "chat") {
    const messageCount = Number(extractMessageCount(item.excerpt) ?? 0);
    if (messageCount > 0) {
      return Math.max(1.2, Math.min(24, Math.sqrt(messageCount) * 0.72));
    }
  }

  return RECORD_DENSITY_BASE_WEIGHTS[item.kind] ?? 1;
}

function getStemHeight(count: number, maxCount: number, isBirth = false) {
  if (count <= 0) return isBirth ? 74 : 16;
  if (maxCount <= 1) return isBirth ? 86 : 58;

  const minHeight = isBirth ? 76 : 42;
  const maxHeight = isBirth ? 190 : 220;
  const ratio = Math.sqrt(count / maxCount);

  return Math.round(minHeight + (maxHeight - minHeight) * ratio);
}

function getHeatLevel(count: number, maxCount: number): TimelineHeatLevel {
  if (count <= 0) return "empty";
  if (maxCount <= 1) return "medium";

  const ratio = count / maxCount;
  if (ratio >= 0.82) return "peak";
  if (ratio >= 0.48) return "high";
  if (ratio >= 0.18) return "medium";
  return "low";
}

function getPointPosition(index: number, pointCount: number, mode: TimelineMode, isBirth: boolean) {
  if (pointCount === 1) return isBirth ? 12 : 50;

  const progress = index / Math.max(pointCount - 1, 1);
  if (mode === "year") return 12 + progress * 76;

  return 10 + progress * 80;
}

function buildEventMarkers(
  events: LifeEvent[],
  points: TimelinePoint[],
  mode: TimelineMode,
  selectedYear: string | null
) {
  const markerPoints = points
    .filter((point) => {
      if (point.isUnknown) return false;
      if (mode === "day") return isFullDate(point.id);
      if (mode === "month") return /^\d{4}-\d{2}$/.test(point.id);
      return /^\d{4}$/.test(point.id);
    })
    .sort((left, right) => left.id.localeCompare(right.id));

  if (markerPoints.length === 0) return [];

  const pointPositions = new Map(markerPoints.map((point) => [point.id, point.position]));
  const defaultStep = markerPoints.length > 1 ? markerPoints[1].position - markerPoints[0].position : 12;

  return events
    .filter((event) => {
      if (!isFullDate(event.date)) return false;
      if (mode === "year" && event.scope === "minor") return false;
      if (mode !== "year" && selectedYear && !event.date.startsWith(`${selectedYear}-`)) return false;
      return true;
    })
    .map((event) => {
      const [yearText, monthText, dayText] = event.date.split("-");
      const id = mode === "day" ? event.date : mode === "month" ? `${yearText}-${monthText}` : yearText;
      const startPosition = pointPositions.get(id);

      if (startPosition === undefined) return null;

      const nextPoint = markerPoints.find((point) => point.id > id);
      const progress =
        mode === "day"
          ? 0
          : mode === "month"
            ? (Number(dayText) - 1) / Math.max(1, daysInMonth(Number(yearText), Number(monthText)) - 1)
            : getYearProgress(Number(yearText), Number(monthText), Number(dayText));
      const nextPosition =
        mode === "month" || mode === "day"
          ? Math.min(97, startPosition + defaultStep)
          : nextPoint?.position ?? Math.min(97, startPosition + defaultStep);
      const yearSpan = mode === "year" && nextPoint ? Math.max(1, Number(nextPoint.id) - Number(yearText)) : 1;
      const scaledProgress = mode === "year" ? progress / yearSpan : progress;
      const position = Math.min(96, Math.max(5, startPosition + (nextPosition - startPosition) * scaledProgress));
      const nearestPoint = markerPoints.reduce<TimelinePoint | null>((nearest, point) => {
        if (!nearest) return point;
        return Math.abs(point.position - position) < Math.abs(nearest.position - position) ? point : nearest;
      }, null);
      const isCloseToPoint = nearestPoint ? Math.abs(nearestPoint.position - position) < 3.2 : false;
      const side = isCloseToPoint && nearestPoint?.side === "down" ? "up" : "down";
      const tone = event.scope === "minor" ? "green" : "blue";

      return { event, position, side, tone };
    })
    .filter((marker): marker is { event: LifeEvent; position: number; side: "up" | "down"; tone: "blue" | "green" } => Boolean(marker))
    .sort((left, right) => left.position - right.position);
}

function getYearProgress(year: number, month: number, day: number) {
  const current = new Date(year, month - 1, day).getTime();
  const start = new Date(year, 0, 1).getTime();
  const end = new Date(year + 1, 0, 1).getTime();

  if (!Number.isFinite(current) || end <= start) return 0;
  return Math.min(0.98, Math.max(0, (current - start) / (end - start)));
}

function isTimelineDisplayPositionVisible(position: number) {
  return position >= 8 && position <= 92;
}

function getTimelineTravelPagePosition(index: number, totalCount: number, page: number) {
  const pointPage = Math.floor(index / TIMELINE_TRAVEL_POINTS_PER_PAGE);
  const pageStartIndex = pointPage * TIMELINE_TRAVEL_POINTS_PER_PAGE;
  const itemIndexInPage = index - pageStartIndex;
  const itemCountInPage = Math.min(TIMELINE_TRAVEL_POINTS_PER_PAGE, Math.max(1, totalCount - pageStartIndex));
  const pageStep = getTimelineTravelPageStep();
  const blockStart = 50 - ((itemCountInPage - 1) * pageStep) / 2;
  const safePosition =
    itemCountInPage >= TIMELINE_TRAVEL_POINTS_PER_PAGE
      ? TIMELINE_TRAVEL_SAFE_START + itemIndexInPage * pageStep
      : blockStart + itemIndexInPage * pageStep;

  return (pointPage - page) * 100 + safePosition;
}

function getTimelineTravelPageStep() {
  return (TIMELINE_TRAVEL_SAFE_END - TIMELINE_TRAVEL_SAFE_START) / Math.max(1, TIMELINE_TRAVEL_POINTS_PER_PAGE - 1);
}

function getTimelineTravelEventPosition(event: LifeEvent, fallbackPosition: number, points: TimelinePoint[], page: number) {
  if (!isFullDate(event.date) || points.length === 0) return fallbackPosition;

  const [yearText, monthText, dayText] = event.date.split("-");
  const yearIndex = points.findIndex((point) => point.id === yearText);
  if (yearIndex < 0) return fallbackPosition;

  const pointPage = Math.floor(yearIndex / TIMELINE_TRAVEL_POINTS_PER_PAGE);
  const basePosition = getTimelineTravelPagePosition(yearIndex, points.length, page);
  if (pointPage !== page) return basePosition;

  const pageStartIndex = pointPage * TIMELINE_TRAVEL_POINTS_PER_PAGE;
  const itemIndexInPage = yearIndex - pageStartIndex;
  const itemCountInPage = Math.min(TIMELINE_TRAVEL_POINTS_PER_PAGE, Math.max(1, points.length - pageStartIndex));
  const pageStep = getTimelineTravelPageStep();
  const yearProgress = getYearProgress(Number(yearText), Number(monthText), Number(dayText));
  const edgeEventRoom = pageStep * 0.34;
  const minPosition = TIMELINE_TRAVEL_SAFE_START - edgeEventRoom;
  const maxPosition = TIMELINE_TRAVEL_SAFE_END + edgeEventRoom;
  const leftRoom =
    itemIndexInPage > 0 ? pageStep * 0.42 : Math.min(pageStep * 0.42, basePosition - minPosition);
  const rightRoom =
    itemIndexInPage < itemCountInPage - 1
      ? pageStep * 0.42
      : Math.min(pageStep * 0.42, maxPosition - basePosition);
  const offset =
    yearProgress < 0.5
      ? -(0.5 - yearProgress) * 2 * leftRoom
      : (yearProgress - 0.5) * 2 * rightRoom;

  return Math.min(maxPosition, Math.max(minPosition, basePosition + offset));
}

function buildLifeMapMilestones(birthDate: string | null | undefined, configs: LifeMapMilestoneConfig[]): LifeMapMilestone[] {
  if (!birthDate || !isFullDate(birthDate)) return [];

  return normalizeLifeMapMilestones(configs)
    .filter((config) => config.isVisible)
    .map((config) => {
      const date = resolveLifeMapMilestoneDate(birthDate, config, false);
      if (!date) return null;
      return {
        id: config.id,
        date,
        label: config.name,
        description: getLifeMapMilestoneDescription(config),
        kind: config.kind,
        config
      };
    })
    .filter((milestone): milestone is LifeMapMilestone => Boolean(milestone))
    .sort((left, right) => left.date.localeCompare(right.date));
}

function resolveLifeMapMilestoneDate(
  birthDate: string | null | undefined,
  milestone: LifeMapMilestoneConfig,
  includeFuture: boolean
) {
  if (!birthDate || !isFullDate(birthDate)) return null;
  const birth = parseLocalDate(birthDate);
  if (!birth) return null;

  let date: Date | null = null;
  if (milestone.type === "age") {
    const age = Number.parseInt(milestone.value, 10);
    if (!Number.isFinite(age) || age < 0 || age > 130) return null;
    date = new Date(birth.getFullYear() + age, birth.getMonth(), birth.getDate());
  } else if (milestone.type === "date") {
    if (!isFullDate(milestone.value)) return null;
    date = parseLocalDate(milestone.value);
  } else if (milestone.type === "year") {
    if (!/^\d{4}$/.test(milestone.value)) return null;
    date = new Date(Number.parseInt(milestone.value, 10), 6, 1);
  }

  if (!date) return null;
  if (!includeFuture && date > new Date()) return null;
  return toDateInputValue(date);
}

function getLifeMapMilestoneDescription(milestone: LifeMapMilestoneConfig) {
  if (milestone.kind === "adult") return "성인이 된 무렵";
  if (milestone.kind === "school") return `${milestone.name}을 지나던 시기`;
  if (milestone.type === "age") return `${milestone.value}살이 된 무렵`;
  if (milestone.type === "year") return `${milestone.value}년 무렵`;
  return milestone.value;
}

function getLifeMapMilestoneBasisLabel(milestone: LifeMapMilestoneConfig) {
  if (milestone.type === "age") return `나이 기준 · ${milestone.value}세`;
  if (milestone.type === "year") return `연도 기준 · ${milestone.value}년`;
  return "날짜 기준";
}

function formatManagedMilestoneDate(date: string, type: LifeMapMilestoneBasis) {
  if (type === "year") return `${date.slice(0, 4)}년`;
  return date;
}

function validateLifeMapMilestoneForm(form: LifeMapMilestoneForm) {
  if (!form.name.trim()) return "이정표 이름을 입력해 주세요.";
  const value = form.value.trim();
  if (!value) return "기준값을 입력해 주세요.";
  if (form.type === "age") {
    const age = Number.parseInt(value, 10);
    if (!/^\d+$/.test(value) || !Number.isFinite(age) || age < 0 || age > 130) {
      return "나이 기준은 0~130 사이 숫자로 입력해 주세요.";
    }
  }
  if (form.type === "date" && !isFullDate(value)) return "날짜는 YYYY-MM-DD 형식으로 입력해 주세요.";
  if (form.type === "year" && !/^\d{4}$/.test(value)) return "연도는 YYYY 형식으로 입력해 주세요.";
  return "";
}

function splitLifeMapDateValue(value: string) {
  const [year = "", month = "", day = ""] = value.split("-");
  return {
    year: year.replace(/\D/g, "").slice(0, 4),
    month: month.replace(/\D/g, "").slice(0, 2),
    day: day.replace(/\D/g, "").slice(0, 2)
  };
}

function normalizeLifeMapMilestoneValue(type: LifeMapMilestoneBasis, value: string) {
  const trimmedValue = value.trim();
  if (type === "age") return String(Number.parseInt(trimmedValue, 10));
  return trimmedValue;
}

function buildLifeMapRange(birthDate?: string | null, targetAge = 100): LifeMapRange | null {
  if (!birthDate || !isFullDate(birthDate)) return null;

  const birth = parseLocalDate(birthDate);
  if (!birth) return null;

  const normalizedTargetAge = normalizeLifeMapRangeTargetAge(targetAge);
  const today = new Date();
  const hundred = new Date(birth.getFullYear() + normalizedTargetAge, birth.getMonth(), birth.getDate());
  const totalMs = hundred.getTime() - birth.getTime();
  const elapsedMs = today.getTime() - birth.getTime();
  const progress = totalMs > 0 ? Math.min(1, Math.max(0, elapsedMs / totalMs)) : 0;

  return {
    birthDate: toDateInputValue(birth),
    todayDate: toDateInputValue(today),
    hundredDate: toDateInputValue(hundred),
    targetAge: normalizedTargetAge,
    nowPosition: getLifeRangeDatePosition({ birth, hundred }, today),
    progressPercent: Math.round(progress * 100)
  };
}

function getCurrentAgeFromBirthDate(birthDate?: string | null) {
  if (!birthDate || !isFullDate(birthDate)) return null;
  const birth = parseLocalDate(birthDate);
  if (!birth) return null;

  const today = new Date();
  let age = today.getFullYear() - birth.getFullYear();
  const birthdayThisYear = new Date(today.getFullYear(), birth.getMonth(), birth.getDate());
  if (today < birthdayThisYear) age -= 1;
  return Math.max(0, age);
}

function parseLocalDate(value: string) {
  if (!isFullDate(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return Number.isFinite(date.getTime()) ? date : null;
}

function getLifeMapMilestoneLift(index: number) {
  const lifts = [52, 68, 44, 82, 58, 74];
  return lifts[index % lifts.length];
}

function getLifeMapPointPosition(point: TimelinePoint, range: LifeMapRange | null) {
  if (!range || point.isUnknown) return point.position;

  if (point.isBirth) return 4;

  const year = Number(point.id);
  if (!Number.isFinite(year)) return point.position;

  const birthYear = Number(range.birthDate.slice(0, 4));
  const todayYear = Number(range.todayDate.slice(0, 4));
  if (year <= birthYear) return 4;
  if (year >= todayYear) return range.nowPosition;

  return getLifeMapRangePosition(range, `${year}-07-01`);
}

function getLifeMapDatePosition(points: TimelinePoint[], date: string, range: LifeMapRange | null) {
  if (range) return getLifeMapRangePosition(range, date);
  return getLifeMapEventPosition(points, date);
}

function getLifeMapRangePosition(range: LifeMapRange, date: string) {
  const parsedDate = parseLocalDate(date);
  if (!parsedDate) return null;

  const birth = parseLocalDate(range.birthDate);
  const hundred = parseLocalDate(range.hundredDate);
  if (!birth || !hundred) return null;

  return getLifeRangeDatePosition({ birth, hundred }, parsedDate);
}

function getLifeRangeDatePosition(range: { birth: Date; hundred: Date }, date: Date) {
  const totalMs = range.hundred.getTime() - range.birth.getTime();
  const elapsedMs = date.getTime() - range.birth.getTime();
  const progress = totalMs > 0 ? Math.min(1, Math.max(0, elapsedMs / totalMs)) : 0;
  return 4 + progress * 92;
}

function getLifeMapStarTop(index: number, point: TimelinePoint) {
  return 50;
}

function getLifeMapDustOffsets(heatLevel: TimelineHeatLevel) {
  if (heatLevel === "empty" || heatLevel === "low") return [];

  const medium = [
    { x: -14, y: -12, size: 3 },
    { x: 16, y: 10, size: 2 }
  ];
  const high = [
    ...medium,
    { x: -24, y: 14, size: 2 },
    { x: 26, y: -15, size: 3 }
  ];
  const peak = [
    ...high,
    { x: -38, y: -24, size: 3 },
    { x: 42, y: 22, size: 2 },
    { x: 4, y: -34, size: 2 }
  ];

  if (heatLevel === "peak") return peak;
  if (heatLevel === "high") return high;
  return medium;
}

function getLifeMapEventSide(index: number) {
  return "up";
}

function getLifeMapEventLength(index: number) {
  const lengths = [78, 92, 68, 84, 72, 98];
  return lengths[index % lengths.length];
}

function formatEventDateShort(date: string) {
  if (!isFullDate(date)) return date;
  const [, month, day] = date.split("-");
  return `${Number(month)}월 ${Number(day)}일`;
}

function getLifeMapEventPosition(points: TimelinePoint[], date: string) {
  if (!isFullDate(date)) return null;

  const [yearText, monthText, dayText] = date.split("-");
  const yearPointIndex = points.findIndex((point) => point.id === yearText);
  if (yearPointIndex < 0) return null;

  const yearPoint = points[yearPointIndex];
  const nextPoint = points[yearPointIndex + 1];
  const progress = getYearProgress(Number(yearText), Number(monthText), Number(dayText));
  const nextPosition = nextPoint?.position ?? Math.min(96, yearPoint.position + 3);

  return Math.min(96, Math.max(4, yearPoint.position + (nextPosition - yearPoint.position) * progress));
}

function daysInMonth(year: number, month: number) {
  return new Date(year, month, 0).getDate();
}

function getDayNumber(date: string) {
  if (!isFullDate(date)) return null;
  const day = Number(date.slice(8, 10));
  return Number.isFinite(day) && day > 0 ? day : null;
}

function getKindsInItems(items: ArchiveItem[]) {
  const order: ArchiveKind[] = ["diary", "calendar", "location", "photo", "video", "chat", "text", "music", "other"];
  return order.filter((kind) => items.some((item) => item.kind === kind));
}

function getKindMarkTitle(kinds: ArchiveKind[]) {
  return kinds.map((kind) => KIND_LABEL[kind]).join(", ");
}

function getPointTitle(point: TimelinePoint) {
  if (point.isBirth) return `${point.id}: 태어난 날`;
  if (point.count === 0) return `${point.label}: 기록 없음`;
  return `${point.label}: ${point.count}개 기록`;
}

function getPointHoverNote(point: TimelinePoint) {
  if (point.isBirth) return "여기서 모든 시간이 시작됐다.";
  if (point.count === 0) return "기록은 없지만 시간은 흘렀다.";

  if (point.id.length === 4) return `${point.id}년, ${point.count.toLocaleString()}개의 기억이 머문 해.`;
  if (point.id.length === 7) {
    return `${Number(point.id.slice(5, 7))}월, ${point.count.toLocaleString()}개의 기억이 머문 달.`;
  }
  return `${Number(point.id.slice(8, 10))}일, ${point.count.toLocaleString()}개의 기억이 머문 날.`;
}

function getAvailableYears(items: ArchiveItem[], fallbackYear: number) {
  const years = new Set<number>([fallbackYear]);

  items.forEach((item) => {
    if (item.date !== "unknown") {
      const year = Number(item.date.slice(0, 4));
      if (Number.isFinite(year)) years.add(year);
    }
  });

  return [...years].sort((left, right) => left - right);
}

function getBucketId(date: string, mode: TimelineMode) {
  if (mode === "year") return date.slice(0, 4);
  if (mode === "month") return date.slice(0, 7);
  return date;
}

function getPointLabel(id: string, mode: TimelineMode) {
  if (mode === "year") return id;
  if (mode === "month") return `${Number(id.slice(5, 7))}월`;
  return `${Number(id.slice(8, 10))}`;
}

function getPointSublabel(id: string, mode: TimelineMode) {
  if (mode === "year") return "연도";
  if (mode === "month") return `${id.slice(0, 4)}년`;
  return `${id.slice(0, 4)}년 ${Number(id.slice(5, 7))}월`;
}

function getPointHeading(point: TimelinePoint) {
  if (point.isBirth) return `${point.id} 태어난 날`;
  return point.isUnknown ? "날짜 미확인" : point.id;
}

function getPointDescription(point: TimelinePoint) {
  if (point.isUnknown) return "날짜를 읽지 못한 기록들을 따로 모았습니다.";
  if (point.isBirth) return "여기서 LifeLine이 시작됩니다. 원하면 이 날을 중요한 날로 표시해 둘 수 있습니다.";
  return "이 날 발견된 기록을 종류별로 모았습니다.";
}

function renderModeLabel(mode: TimelineMode, year: string | null, month: string | null) {
  if (mode === "year") return "전체 연도";
  if (mode === "month") return year ? `${year}년` : "연도";
  return `${year}년 ${Number(month)}월`;
}

function getKindSummary(items: ArchiveItem[]) {
  const order: ArchiveKind[] = ["diary", "calendar", "location", "photo", "video", "chat", "text", "music", "other"];
  const counts = items.reduce(
    (accumulator, item) => {
      accumulator[item.kind] += 1;
      return accumulator;
    },
    {
      photo: 0,
      video: 0,
      diary: 0,
      chat: 0,
      text: 0,
      music: 0,
      calendar: 0,
      location: 0,
      other: 0,
      unknown: 0
    } satisfies Record<ArchiveKind, number>
  );

  return order
    .filter((kind) => counts[kind] > 0)
    .map((kind) => ({ kind, count: counts[kind] }));
}

function getRecordTitle(item: ArchiveItem) {
  if (item.kind === "chat") {
    if (isKakaoTalkRecord(item)) {
      const roomName = extractKakaoTalkRoomName(item);
      return roomName ? `${roomName} 카카오톡 대화` : "카카오톡 대화";
    }
    const discordTitle = extractDiscordChatName(item);
    if (!discordTitle) return "Discord 대화";

    return looksLikeDiscordRoomName(discordTitle) ? `${discordTitle} 대화` : `${discordTitle}님과의 대화`;
  }

  if (item.kind === "diary") return item.page ? `${item.date} 일기` : "일기 기록";
  if (item.kind === "photo") return "사진 기록";
  if (item.kind === "video") return "영상 기록";
  if (item.kind === "text") return "텍스트 기록";
  if (item.kind === "music") return "음악 기록";
  if (item.kind === "calendar") return item.name || "캘린더 일정";
  if (item.kind === "location") return "이동 기록";
  if (item.kind === "other") return "기타 기록";
  if (item.kind === "unknown") return "미확인 기록";

  return item.name;
}

function getRecordIconSpec(item: ArchiveItem) {
  const id = getRecordIconId(item);
  return {
    id,
    ...RECORD_ICON_REGISTRY[id]
  };
}

function getRecordIconId(item: ArchiveItem): RecordIconId {
  const extension = getFileExtensionKey(item);

  if (item.kind === "chat") {
    return isKakaoTalkRecord(item) ? "kakao" : "discord";
  }

  if (item.kind === "diary") {
    return extension === "pdf" || item.source_path.toLowerCase().includes(".pdf") ? "pdf" : "diary";
  }

  if (item.kind === "text") {
    return extension === "html" || extension === "htm" || extension === "url" ? "web" : "text";
  }

  if (item.kind === "other") {
    if (extension === "pdf") return "pdf";
    if (extension === "html" || extension === "htm" || extension === "url") return "web";
    return "other";
  }

  if (item.kind === "unknown") return "unknown";
  return item.kind;
}

function getRecordSubtitle(item: ArchiveItem) {
  if (item.kind === "chat") {
    const count = extractMessageCount(item.excerpt);
    return [isKakaoTalkRecord(item) ? "카카오톡 TXT" : "Discord HTML", item.date, count ? `메시지 ${count}개` : null]
      .filter(Boolean)
      .join(" · ");
  }

  if (item.kind === "diary") return `PDF 일기 · ${summarizeSourceName(cleanSourceName(item.name))}`;
  if (item.kind === "photo") return `이미지 · ${summarizeSourceName(cleanSourceName(item.name))}`;
  if (item.kind === "video") return `동영상 · ${summarizeSourceName(cleanSourceName(item.name))}`;
  if (item.kind === "text") return `텍스트 · ${summarizeSourceName(cleanSourceName(item.name))}`;
  if (item.kind === "music") return `음악 · ${summarizeSourceName(cleanSourceName(item.name))}`;
  if (item.kind === "calendar") return `캘린더 일정 · ${item.date}`;
  if (item.kind === "location") return `Google Timeline · ${item.date}`;
  if (item.kind === "other") return `기타 · ${summarizeSourceName(cleanSourceName(item.name))}`;
  if (item.kind === "unknown") return `미확인 · ${summarizeSourceName(cleanSourceName(item.name))}`;

  return summarizeSourceName(cleanSourceName(item.name));
}

function isKakaoTalkRecord(item: ArchiveItem) {
  const source = `${item.source_path} ${item.name}`.toLowerCase();
  return source.includes("kakaotalk") || source.includes("kakao") || source.includes("talk_");
}

function isYouTubeHistoryRecord(item: ArchiveItem) {
  const text = [
    item.name,
    item.excerpt,
    item.path,
    item.source_path
  ]
    .filter(Boolean)
    .join(" ")
    .toLocaleLowerCase();

  return text.includes("youtube") || text.includes("유튜브") || text.includes("watch-history") || text.includes("search-history");
}

function extractKakaoTalkRoomName(item: ArchiveItem) {
  const embeddedName = item.name.match(/카카오톡\s*-\s*([^-#]+)/)?.[1]?.trim();
  if (embeddedName) return normalizeKakaoTalkRoomName(embeddedName);

  const pathParts = `${item.source_path}/${item.name}`
    .split(/[\\/]/)
    .map((part) => part.trim())
    .filter(Boolean);

  for (let index = pathParts.length - 1; index >= 0; index -= 1) {
    const roomName = kakaoTalkRoomNameFromPathPart(pathParts[index]);
    if (roomName) return roomName;
  }

  return null;
}

function kakaoTalkRoomNameFromPathPart(part: string) {
  const withoutExtension = part.replace(/\.[^.]+$/, "").trim();
  const kakaotalkMatch = withoutExtension.match(/(?:Kakaotalk|KakaoTalk|카카오톡)[_\-\s]*(?:Chat|채팅)?[_\-\s]*(.+)$/i);
  if (kakaotalkMatch?.[1]) return normalizeKakaoTalkRoomName(kakaotalkMatch[1]);

  if (/^Talk[_\-\s]/i.test(withoutExtension)) return null;
  return null;
}

function normalizeKakaoTalkRoomName(value: string) {
  return value
    .replace(/^Chat[_\-\s]*/i, "")
    .replace(/^채팅방?[_\-\s]*/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractDiscordChatName(item: ArchiveItem) {
  const candidates = [item.name, item.source_path, getSourceFileName(item)];

  for (const candidate of candidates) {
    const discordName = extractDiscordTargetName(candidate);
    if (discordName) return discordName;
  }

  return null;
}

function extractDiscordTargetName(value: string) {
  const cleaned = cleanSourceName(value.split(/[\\/]/).pop() || value);
  const directMessage = cleaned.match(/Direct Messages\s*-\s*(.+?)(?:\s*\[[^\]]+\]|$)/i)?.[1]?.trim();
  if (directMessage) return directMessage;

  const discordTitle = cleaned.match(/Discord\s*-\s*(.+)$/i)?.[1]?.trim();
  if (discordTitle && !/^대화$/i.test(discordTitle)) return normalizeDiscordChannelTitle(discordTitle);

  return null;
}

function looksLikeDiscordRoomName(value: string) {
  return value.includes("/") || value.includes("#") || value.includes(" / ");
}

function normalizeDiscordChannelTitle(value: string) {
  const cleaned = value.replace(/\s*\[[^\]]+\]$/, "").replace(/\s*\/\s*/g, " #").trim();
  const parts = cleaned.split(/\s+-\s+/).filter(Boolean);

  if (parts.length >= 2) {
    return `${parts[0]} #${parts.slice(1).join(" ")}`;
  }

  return cleaned;
}

function cleanSourceName(name: string) {
  return name
    .replace(/^\d{4}-\d{2}-\d{2} chat - /, "")
    .replace(/^\d{4}-\d{2}-\d{2} diary - /, "")
    .replace(/^\d{4}-\d{2}-\d{2} calendar - /, "")
    .replace(/^\d{4}-\d{2} monthly diary - /, "")
    .replace(/\.[^.]+$/, "")
    .trim();
}

function summarizeSourceName(name: string) {
  const dateTime = extractReadableDateTime(name);
  if (dateTime) return dateTime;

  const withoutIds = name
    .replace(/\[[^\]]+\]/g, "")
    .replace(/[a-f0-9]{12,}/gi, "")
    .replace(/[_-]{2,}/g, "-")
    .replace(/\s{2,}/g, " ")
    .trim();

  return truncateMiddle(withoutIds || name, 42);
}

function summarizeMediaName(name: string) {
  const cleaned = cleanSourceName(name);
  const dateTime = extractReadableDateTime(cleaned);
  const meaningfulName = cleaned
    .replace(/\b(19|20)\d{2}[-_.\s]?\d{2}[-_.\s]?\d{2}\b/g, " ")
    .replace(/\b\d{6,8}[_-]?\d{4,6}\b/g, " ")
    .replace(/\b\d{4}[-_.]\d{2}[-_.]\d{2}\b/g, " ")
    .replace(/\b\d{2}[-_.]\d{2}[-_.]\d{2}\b/g, " ")
    .replace(/\b\d{2}[:시]\d{2}([:분]\d{2})?\b/g, " ")
    .replace(/\b(vid|mov|img|dsc|kakaotalk|video|screenrecording|recording|clip)\b/gi, " ")
    .replace(/\b(mp4|mov|webm|avi|mkv)\b/gi, " ")
    .replace(/[_-]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();

  if (/[\p{L}\uAC00-\uD7A3]/u.test(meaningfulName) && meaningfulName.length >= 2) {
    return truncateMiddle(meaningfulName, 26);
  }

  return dateTime || truncateMiddle(cleaned || "영상 기록", 26);
}

function buildFilePreviewUrl(url: string, item: ArchiveItem, pageHint?: number | null) {
  if (!item.source_path.toLowerCase().endsWith(".pdf") || !pageHint) return url;
  return `${url}#page=${Math.max(1, pageHint)}`;
}

function extractReadableDateTime(name: string) {
  const compact = name.match(/(19|20)(\d{2})(\d{2})(\d{2})[_-]?(\d{2})?(\d{2})?/);
  if (compact) {
    const [, century, year, month, day, hour, minute] = compact;
    return `${century}${year}-${month}-${day}${hour && minute ? ` ${hour}:${minute}` : ""}`;
  }

  const separated = name.match(/((?:19|20)\d{2})[-_.](\d{2})[-_.](\d{2})(?:[-_](\d{2})h?(\d{2})m?)?/);
  if (separated) {
    const [, year, month, day, hour, minute] = separated;
    return `${year}-${month}-${day}${hour && minute ? ` ${hour}:${minute}` : ""}`;
  }

  return null;
}

function extractMessageCount(excerpt: string | null) {
  return excerpt?.match(/^(\d+)\s+chat messages/)?.[1] ?? null;
}

function truncateMiddle(value: string, maxLength: number) {
  if (value.length <= maxLength) return value;

  const sideLength = Math.floor((maxLength - 1) / 2);
  return `${value.slice(0, sideLength)}…${value.slice(-sideLength)}`;
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function getDrillState(point: TimelinePoint, transition: DrillTransition | null) {
  if (!transition) return "idle";
  return point.id === transition.id ? "focus" : "away";
}

function getPushDistance(point: TimelinePoint, transition: DrillTransition | null) {
  if (!transition || point.id === transition.id) return 0;
  return point.position < transition.position ? -150 : 150;
}

function localizeExcerpt(excerpt: string) {
  const chatCount = extractMessageCount(excerpt);
  if (chatCount) return `${chatCount}개의 채팅 메시지가 이 날짜에 있습니다.`;

  return excerpt
    .replace("chat messages found on this date.", "개의 채팅 메시지가 이 날짜에 있습니다.")
    .replace(DIARY_PENDING_EXCERPT, "빠른 등록 완료. 날짜별 분리는 뒤에서 분석 중입니다.")
    .replace("Monthly diary day placeholder.", "PDF 텍스트를 자동으로 나누지 못했습니다. 일기 보기에서 앱 안으로 원본 PDF를 열 수 있습니다.")
    .replace("Could not find day markers in the PDF text, so it is grouped as a monthly diary.", "PDF에서 날짜 표시를 찾지 못해 월간 일기로 묶었습니다.");
}

function summarizePath(path: string) {
  const parts = path.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) return path;
  return `${parts[parts.length - 2]}\\${parts[parts.length - 1]}`;
}

function normalizeFolderPath(path: string) {
  return path
    .trim()
    .replace(/\//g, "\\")
    .replace(/\\+/g, "\\")
    .replace(/\\+$/, "")
    .toLowerCase();
}

function isSameFolder(left: string, right: string) {
  return normalizeFolderPath(left) === normalizeFolderPath(right);
}

function isPathInsideFolder(path: string, folder: string) {
  const normalizedPath = normalizeFolderPath(path);
  const normalizedFolder = normalizeFolderPath(folder);
  return normalizedPath === normalizedFolder || normalizedPath.startsWith(`${normalizedFolder}\\`);
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

export default App;
