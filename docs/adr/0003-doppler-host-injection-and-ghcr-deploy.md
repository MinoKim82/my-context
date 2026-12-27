# 0003. Doppler 호스트 주입 및 GHCR 배포 채택

- 상태: accepted
- 날짜: 2026-12-28

## 맥락

Google OAuth 클라이언트 시크릿, DB 암호화 키(`TOKEN_ENCRYPTION_KEY`), `ALLOWED_EMAILS`, `PUBLIC_BASE_URL` 등 민감한 설정을 저장소나 평문 `.env` 파일에 두지 않고 홈서버(`linux/amd64`)에 안전하게 주입해야 한다. 동시에 GitHub Actions로 Docker 이미지를 자동 빌드해 홈서버에서 손쉽게 갱신하고 SQLite WAL DB를 안전하게 백업할 수 있어야 한다.

## 결정

- GitHub Actions에서 `typecheck`, `lint`, `test` 통과 후 멀티스테이지 Docker 이미지(`linux/amd64`)를 빌드해 GHCR(`ghcr.io`)에 푸시한다.
- 시크릿 관리는 Doppler를 쓰며, 호스트에서 `doppler run -- docker compose up -d`로 실행해 `docker-compose.yml`에 명시된 환경변수만 컨테이너에 전달한다. 시크릿 갱신 시에는 `--force-recreate`로 반영한다.
- 컨테이너 이미지에는 Doppler CLI나 `DOPPLER_TOKEN`을 포함하지 않는다.
- 컨테이너 포트는 호스트 `127.0.0.1:3000`에만 바인딩하고 외부 HTTPS 노출은 앞단 리버스 프록시 또는 터널에 위임한다. Fastify `trustProxy`는 루프백(`127.0.0.1`)으로 제한하고 OAuth redirect URI는 `PUBLIC_BASE_URL`을 정본으로 쓴다.
- SQLite WAL 백업은 호스트 파일 복사를 금지하고, 컨테이너 내부 스케줄러(또는 `docker exec`)가 `better-sqlite3`의 `db.backup()` API로 스냅샷을 생성한다.

## 결과

- 컨테이너가 침해되어도 Doppler 프로젝트 토큰이 노출되지 않으며 이미지가 플랫폼 중립적으로 유지된다.
- 홈서버 호스트 디스크에 평문 `.env` 파일이 남지 않는다.
- 호스트 초기 설정 시 Doppler CLI 설치와 연결이 필요하며, `TOKEN_ENCRYPTION_KEY`가 바뀐 상태에서 과거 백업을 복원하면 `oauth_tokens`는 대시보드에서 재인증해야 한다.

## 대안

- 컨테이너 엔트리포인트에 Doppler CLI를 내장하고 `DOPPLER_TOKEN`을 전달한다: 컨테이너 내부에 토큰이 노출되고 기동 시 외부 네트워크 장애에 취약해 채택하지 않았다.
- 호스트에 `.env` 파일을 생성해 마운트한다: 평문 시크릿 파일이 디스크에 남아 보안 위험이 커 채택하지 않았다.
- 호스트 cron에서 DB 파일을 직접 복사한다: WAL 모드에서 일관성이 깨지거나 파일 락 충돌 위험이 있어 채택하지 않았다.
