# 0005. Google Drive 증분 동기화 및 Write-through 낙관적 잠금 채택

- 상태: accepted
- 날짜: 2026-12-28

## 맥락

Obsidian 볼트는 Google Drive에 저장되어 사용자가 외부 Obsidian 앱에서도 수시로 편집한다. 동시에 여러 AI 에이전트가 MCP를 통해 노트를 검색하고 생성/수정할 수 있어야 하며, 웹 대시보드에서는 이미지와 PDF 첨부 문서도 열람할 수 있어야 한다. Google Drive는 동명 파일 허용, 폴더 이동 시 자손 이벤트 미발행, 외부 클라이언트 동시 편집 같은 특성이 있어 이를 고려한 동기화와 쓰기 제어가 필요하다.

## 결정

- 인증은 기존 Google Cloud 프로젝트(`gworkspace-504909`)의 Google OAuth 앱을 연동한다. 웹 로그인은 `ALLOWED_EMAILS` 화이트리스트로 제한하고, Drive 접근은 앱 레벨에서 설정된 `DRIVE_ROOT_FOLDER_ID` 하위 트리(My Drive 전용, Shortcut MIME 제외)로 제한한다. 대시보드에 OAuth 토큰 상태 표시와 원클릭 재인증 흐름을 둔다.
- 볼트 인덱싱은 Google Drive Changes API(`startPageToken`) 기반 증분 동기화(주기적 폴링 + 대시보드 수동 동기화)로 수행하고, 폴더 트리(`parent_drive_id`, `is_folder`)를 함께 추적해 move-in(하위 재귀 backfill), move-out/trash(자손 일괄 비활성화), 이름 변경(자손 경로 재계산)을 처리한다.
- `vault_files.path`는 Google Drive 동명 파일과 삭제 후 재생성을 수용하기 위해 UNIQUE 제약을 두지 않고 일반 인덱스로 관리한다. 모든 경로는 Unicode NFC로 정규화하며, 활성 동명 파일이 2개 이상이면 `AMBIGUOUS_PATH` 에러와 후보 `drive_file_id` 목록을 반환한다.
- 노트 쓰기(`create_note`, `update_note`, `.md` 파일 한정)는 Write-through 방식으로 구현한다. 서버 내부 per-note mutex로 동일 노트 쓰기를 직렬화하고, 쓰기 직전 Drive에서 최신 메타(`parents`, `headRevisionId`, `md5Checksum`, `trashed`)를 Pre-check해 루트 하위 소속과 불투명 `expected_revision`(0바이트 파일의 빈 `md5Checksum` null-safe 처리 포함)을 검증한다. 불일치 시 덮어쓰지 않고 `CONFLICT` 에러와 최신 본문을 반환한다.
- 이미지/PDF 첨부파일은 온디맨드 프록시(`/api/vault/assets/:fileId`)와 로컬 디스크 캐시(키: `${drive_file_id}_${md5_checksum}`, `Range` 요청 지원)로 제공한다. 로컬 `vault_files(trashed=0)` 소속 검증으로 IDOR를 차단하고, `X-Content-Type-Options: nosniff`와 래스터 이미지/PDF 인라인 허용, `.svg`/`.html` 등 실행 가능 MIME의 `Content-Disposition: attachment` + `CSP: default-src 'none'`을 강제한다.

## 결과

- 동명 파일, 폴더 이동/이름 변경, 한글 NFD/NFC 차이로 동기화가 영구 중단되는 문제를 방지한다.
- 외부 Obsidian 앱 수정과 에이전트 수정이 겹칠 때 조용한 덮어쓰기를 차단하고 에이전트가 최신 본문 기준으로 병합/재시도할 수 있다.
- 쓰기마다 Drive Pre-check API 1회가 추가되며, Pre-check와 `files.update` 사이의 짧은 레이스 윈도우는 Drive API v3 제약상 완전히 제거할 수 없다(발생 시 Drive 버전 히스토리로 복구한다).

## 대안

- Write-behind(로컬 SQLite 선반영 후 비동기 Drive 업로드): 충돌 감지가 지연되어 에이전트에 즉시 `CONFLICT`를 돌려줄 수 없고 별도 충돌 해결 UI가 필요해 채택하지 않았다.
- Drive Push Notification 웹훅: 홈서버 공개 웹훅 엔드포인트 관리와 채널 만료 갱신 복잡도가 높아 개인 볼트 규모에서는 Changes API 폴링과 수동 동기화로 충분하다고 판단했다.
- 충돌 시 사본 파일 자동 생성: 볼트에 충돌 파일이 누적되어 사용자 수동 정리 부담이 커 채택하지 않았다.
- Google Service Account 단독 사용: 기존 OAuth 앱(`gworkspace-504909`)으로 통합 관리하기로 해 채택하지 않았다.
