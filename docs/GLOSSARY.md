# GLOSSARY

my-context 프로젝트에서 사용하는 도메인 용어의 정본이다.

- `Agent Token`: 웹 대시보드에서 에이전트별로 발급/회수하는 MCP Bearer API 토큰. DB에는 SHA-256 해시만 저장하며 `agent_id`와 권한 스코프(`context:read`, `vault:write`, `collab:write`)에 매핑된다.
- `Activity Event`: 협업, 노트, 프로필 변경이 발생할 때 단일 트랜잭션으로 `activity_events` 테이블에 기록되는 통합 이벤트. 단조 증가 정수 `seq` 커서를 갖는다.
- `DriveGateway`: Google Drive API 호출을 감싸는 서버 내부 인터페이스 심. 운영에서는 실제 Drive 어댑터를, 테스트에서는 인메모리 Fake 어댑터를 주입한다.
- `Expected Revision`: 노트(`vault_files`)나 협업 엔티티(`tasks`, `discussion_threads`)를 수정할 때 낙관적 잠금 검증을 위해 클라이언트가 전달하는 불투명 버전 토큰. 서버의 최신 상태와 다르면 `CONFLICT`와 최신 스냅샷을 반환한다.
- `Pinned Note`: 기본 프로필 컨텍스트와 함께 에이전트에게 우선 노출하도록 사용자가 지정한 Obsidian 노트 참조.
- `Vault File`: Google Drive 루트 폴더(`DRIVE_ROOT_FOLDER_ID`) 아래에 동기화된 폴더, 마크다운 노트, 이미지, PDF 등의 메타데이터 레코드. 경로는 Unicode NFC로 정규화한다.
